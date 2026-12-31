import 'server-only';
import { SignJWT, jwtVerify } from 'jose';
import { hashSync, compareSync } from 'bcryptjs';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from './db';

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

export async function signToken(payload: TokenPayload): Promise<string> {
    const jti = payload.jti || crypto.randomUUID();
    const { jti: _ignored, ...rest } = payload;
    return new SignJWT(rest as unknown as Record<string, unknown>)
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

export async function requireAuth(
    request: NextRequest
): Promise<{ user: TokenPayload } | NextResponse> {
    const authHeader = request.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
        const token = authHeader.slice(7);
        const user = await verifyToken(token);
        return { user };
    } catch {
        return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401 });
    }
}

// Only live, approved sessions can be extended, even for tokens issued before approval.
export async function touchPatronSession(user: TokenPayload) {
    if (!user.jti) return 'EXPIRED';
    const cutoff = new Date(Date.now() - SESSION_IDLE_MS);
    const session = { jti: user.jti, userId: user.userId };
    const { count } = await prisma.activeSession.updateMany({
        where: { ...session, lastActivity: { gte: cutoff }, user: { status: 'APPROVED' } },
        data: { lastActivity: new Date() },
    });
    if (count) return 'ACTIVE';

    const patron = await prisma.user.findUnique({ where: { id: user.userId }, select: { status: true } });
    if (patron?.status === 'PENDING') return 'PENDING';
    await prisma.activeSession.deleteMany({ where: { ...session, lastActivity: { lt: cutoff } } });
    return 'EXPIRED';
}

export async function requireActiveSession(
    request: NextRequest
): Promise<{ user: TokenPayload } | NextResponse> {
    const result = await requireAuth(request);
    if (!isAuthResult(result) || result.user.role !== 'PATRON') return result;

    const status = await touchPatronSession(result.user);
    if (status === 'PENDING') {
        return NextResponse.json({ error: 'Account is pending approval' }, { status: 403 });
    }
    if (status === 'EXPIRED') {
        return NextResponse.json(
            { error: 'Session expired', code: 'SESSION_EXPIRED' },
            { status: 401 }
        );
    }
    return result;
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
): Promise<{ user: TokenPayload } | NextResponse> {
    const result = await requireAuth(request);
    if (result instanceof NextResponse) return result;
    if (result.user.role !== 'ADMIN' && result.user.role !== 'SUPER_ADMIN') {
        return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
    }
    return result;
}

export async function requireSuperAdmin(
    request: NextRequest
): Promise<{ user: TokenPayload } | NextResponse> {
    const result = await requireAuth(request);
    if (result instanceof NextResponse) return result;
    if (result.user.role !== 'SUPER_ADMIN') {
        return NextResponse.json({ error: 'Super admin access required' }, { status: 403 });
    }
    return result;
}

export function isAuthResult(
    result: { user: TokenPayload } | NextResponse
): result is { user: TokenPayload } {
    return 'user' in result;
}
