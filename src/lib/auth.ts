import 'server-only';
import { SignJWT, jwtVerify } from 'jose';
import { hashSync, compareSync } from 'bcryptjs';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { clearAuthLimits } from '@/lib/rateLimit';

const JWT_SECRET = new TextEncoder().encode(
    process.env.JWT_SECRET || (() => { throw new Error('JWT_SECRET env var is required'); })()
);

export interface TokenPayload {
    userId: string;
    username: string;
    role: 'SUPER_ADMIN' | 'ADMIN' | 'PATRON' | 'GUEST';
    library: string;
    jti?: string;
}

export const SESSION_IDLE_MS = 10 * 60 * 1000; // 10 minutes

// ActiveSession.library records a seat claim. Only approved patrons claim one.
// Authorization and billing always use the current library on the user row.
export const NO_SEAT = '';

export async function signToken(payload: TokenPayload): Promise<string> {
    const jti = payload.jti || crypto.randomUUID();
    return new SignJWT({ ...payload })
        .setProtectedHeader({ alg: 'HS256' })
        .setJti(jti)
        .setIssuedAt()
        .setExpirationTime('8h')
        .sign(JWT_SECRET);
}

export async function verifyToken(token: string): Promise<TokenPayload> {
    const { payload } = await jwtVerify(token, JWT_SECRET);
    return {
        ...(payload as unknown as TokenPayload),
        jti: payload.jti,
    };
}

export function hashPassword(plain: string): string {
    return hashSync(plain, 10);
}

export function comparePassword(plain: string, hash: string): boolean {
    return compareSync(plain, hash);
}

export async function replacePassword(userId: string, username: string, password: string) {
    await prisma.$transaction([
        prisma.user.update({
            where: { id: userId },
            data: { passwordHash: hashPassword(password), sessions: { deleteMany: {} } },
        }),
        clearAuthLimits(username, 'login', 'reset', 'lookup'),
    ]);
}

type AuthResult = { user: TokenPayload & { jti: string; status: 'APPROVED' | 'PENDING' } };

function expiredSession() {
    return NextResponse.json({ error: 'Session expired', code: 'SESSION_EXPIRED' }, { status: 401 });
}

export async function requireAuth(request: NextRequest): Promise<AuthResult | NextResponse> {
    const authHeader = request.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return requireSession(authHeader.slice(7));
}

export async function requireSession(token: string): Promise<AuthResult | NextResponse> {
    let claims: TokenPayload;
    try {
        claims = await verifyToken(token);
    } catch {
        return expiredSession();
    }
    const { jti, userId } = claims;
    if (!jti || !userId) return expiredSession();

    const session = await prisma.activeSession.findUnique({
        where: { jti, userId, lastActivity: { gt: new Date(Date.now() - SESSION_IDLE_MS) } },
        select: { library: true, user: { select: { username: true, role: true, status: true, library: true } } },
    });
    if (!session?.user) return expiredSession();

    const { username, role, status, library } = session.user;
    if (status === 'BANNED' || (status === 'PENDING' && role !== 'PATRON')) {
        return NextResponse.json({ error: 'Account is not active' }, { status: 403 });
    }
    // Approval requires a fresh login under the library lock.
    if (role === 'PATRON' && status === 'APPROVED' && session.library !== library) return expiredSession();
    return { user: { userId, jti, username, role, status, library } };
}

// Only activity and generation requests renew the idle window. Background reads do not.
export async function requireActiveSession(request: NextRequest, heartbeat = false): Promise<AuthResult | NextResponse> {
    const result = await requireAuth(request);
    if (!isAuthResult(result)) return result;
    const { jti, userId } = result.user;
    const now = new Date();
    const touched = await prisma.activeSession.updateMany({
        where: {
            jti, userId, lastActivity: { gt: new Date(now.getTime() - SESSION_IDLE_MS) },
            user: { status: 'APPROVED' },
        },
        data: { lastActivity: now },
    });
    if (result.user.status === 'PENDING') {
        return heartbeat ? result : NextResponse.json({ error: 'Account is pending approval' }, { status: 403 });
    }
    return touched.count ? result : expiredSession();
}

export async function requirePersonalAuth(request: NextRequest) {
    const result = await requireAuth(request);
    if (isAuthResult(result) && result.user.role === 'GUEST') {
        return NextResponse.json({ error: 'Personal account required' }, { status: 403 });
    }
    return result;
}

export async function requireAdmin(
    request: NextRequest
): Promise<AuthResult | NextResponse> {
    const result = await requireAuth(request);
    if (result instanceof NextResponse) return result;
    if (result.user.role !== 'ADMIN' && result.user.role !== 'SUPER_ADMIN') {
        return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
    }
    return result;
}

export async function requireSuperAdmin(
    request: NextRequest
): Promise<AuthResult | NextResponse> {
    const result = await requireAuth(request);
    if (result instanceof NextResponse) return result;
    if (result.user.role !== 'SUPER_ADMIN') {
        return NextResponse.json({ error: 'Super admin access required' }, { status: 403 });
    }
    return result;
}

export function isAuthResult(
    result: AuthResult | NextResponse
): result is AuthResult {
    return 'user' in result;
}
