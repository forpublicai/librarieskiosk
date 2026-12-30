export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { comparePassword, hashPassword, signToken, SESSION_IDLE_MS } from '@/lib/auth';
import { getFixedWeeklyRenewalWindow } from '@/lib/creditRenewalWindow';
import { renewalIso, resetCreditsIfNeeded } from '@/lib/credits';
import { prisma } from '@/lib/db';
import {
    HOME_ACCESS_COOKIE,
    HOME_LIBRARY_COOKIE,
    HOME_SESSION_MS,
    REMEMBERED_SESSION_MS,
    createHomeAccessCookieValue,
    isHomeAccessEnabled,
} from '@/lib/homeAccess';
import { homeSignInMethods } from '@/lib/homeLibraries';
import { libraryNameToUrlSlug } from '@/lib/library';
import { checkCard, getCardSystem, hashCard, normalizeCardNumber, normalizePin } from '@/lib/libraryCard';
import { DUMMY_BCRYPT_HASH } from '@/lib/security';
import { limitSignIn } from '@/lib/signInLimit';

const MAX_DEVICES = 3;

const refuse = (status: number, error: string) => NextResponse.json({ error }, { status });
const tooMany = () => refuse(429, 'Too many tries. Please wait 15 minutes, then try again.');

function clientAddress(request: NextRequest): string {
    return request.headers.get('x-real-ip')
        ?? request.headers.get('x-forwarded-for')?.split(',')[0].trim()
        ?? 'unknown';
}

/** Cardholders seen this week, or still signed in from an earlier one. */
async function isWeekFull(library: string, cardHash: string, limit: number): Promise<boolean> {
    const { currentResetAt } = getFixedWeeklyRenewalWindow();
    const others = await prisma.user.count({
        where: {
            library,
            cardHash: { not: null },
            NOT: { cardHash },
            OR: [
                { lastLoginAt: { gte: currentResetAt } },
                { sessions: { some: { expiresAt: { gt: new Date() } } } },
            ],
        },
    });
    return others >= limit;
}

/** Returns the account's id, or the response that refuses it. */
async function signInWithCard(request: NextRequest, library: string, body: Record<string, unknown>) {
    const system = getCardSystem(library);
    if (!system) return refuse(503, 'Card sign-in is not working right now. Please ask your library.');

    const typed = normalizeCardNumber(body.cardNumber);
    const pin = normalizePin(body.pin);
    if (!typed || !pin) return refuse(400, 'Enter your library card number and PIN.');

    const limit = await limitSignIn(library, typed, clientAddress(request));
    if (!limit.allowed) return tooMany();

    const check = await checkCard(system, typed, pin);
    if (check.result === 'unavailable') {
        return refuse(503, 'Your library’s card system is not answering. Please try again in a few minutes.');
    }
    if (check.result === 'invalid') return refuse(401, 'That card number and PIN do not match.');
    await limit.clear();
    if (check.result !== 'ok') return refuse(403, 'Your library has put a hold on this card. Please contact them.');

    const cardHash = hashCard(library, check.cardNumber);
    if (await isWeekFull(library, cardHash, system.weeklyPatrons)) {
        return refuse(409, 'All of your library’s places for this week are taken. New places open on Monday.');
    }

    const random = crypto.randomUUID();
    return prisma.user.upsert({
        where: { cardHash },
        update: {},
        create: {
            cardHash,
            library,
            role: 'PATRON',
            // The library vouches for its cardholders, so no one has to approve them.
            status: 'APPROVED',
            username: `card_${random.replaceAll('-', '').slice(0, 16)}`,
            // Unknown to anyone: this account opens only with the card.
            passwordHash: hashPassword(crypto.randomUUID()),
        },
        select: { id: true, status: true },
    });
}

/** For an account made at the kiosk. Staff and guest accounts stay kiosk-only. */
async function signInWithAccount(request: NextRequest, library: string, body: Record<string, unknown>) {
    const { username, password } = body;
    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
        return refuse(400, 'Enter your username and password.');
    }
    const name = username.trim().toLowerCase();
    const limit = await limitSignIn(library, name, clientAddress(request));
    if (!limit.allowed) return tooMany();

    const user = await prisma.user.findUnique({
        where: { username: name },
        select: { id: true, status: true, role: true, library: true, passwordHash: true },
    });
    const eligible = user?.role === 'PATRON' && user.library === library;
    const matches = comparePassword(password, eligible ? user.passwordHash : DUMMY_BCRYPT_HASH);
    if (!eligible || !matches) return refuse(401, 'That username and password do not match an account at this library.');
    await limit.clear();
    return { id: user.id, status: user.status };
}

/**
 * POST /api/auth/home: sign in away from the kiosk.
 *
 * Body: { library: slug, method: 'card' | 'account', remember, ...credentials }
 * Both methods need HOME_ACCESS_ENABLED and the library's HOME_SIGNIN_<SLUG>.
 */
export async function POST(request: NextRequest) {
    if (!isHomeAccessEnabled()) return refuse(404, 'Not found');
    try {
        const body = await request.json().catch(() => null);
        const libraries = await prisma.library.findMany({ select: { name: true } });
        const library = libraries.find(({ name }) => libraryNameToUrlSlug(name) === body?.library)?.name;
        const method = library && homeSignInMethods(library).find((offered) => offered === body.method);
        if (!library || !method) return refuse(400, 'Please choose your library.');

        const account = method === 'card'
            ? await signInWithCard(request, library, body)
            : await signInWithAccount(request, library, body);
        if (account instanceof NextResponse) return account;
        if (account.status === 'BANNED') return refuse(403, 'This account has been suspended.');

        const now = new Date();
        const remembered = body.remember === true;
        const expiresAt = new Date(now.getTime() + (remembered ? REMEMBERED_SESSION_MS : HOME_SESSION_MS));
        const jti = crypto.randomUUID();

        await prisma.activeSession.deleteMany({
            where: {
                library,
                remote: true,
                OR: [
                    { expiresAt: { lte: now } },
                    { expiresAt: null, lastActivity: { lt: new Date(now.getTime() - SESSION_IDLE_MS) } },
                ],
            },
        });
        await prisma.activeSession.create({
            data: { userId: account.id, library, jti, remote: true, expiresAt: remembered ? expiresAt : null },
        });
        // A shared card pushes out its own oldest devices, not other patrons.
        const extra = await prisma.activeSession.findMany({
            where: { userId: account.id, remote: true },
            orderBy: { createdAt: 'desc' },
            skip: MAX_DEVICES,
            select: { id: true },
        });
        await prisma.activeSession.deleteMany({ where: { id: { in: extra.map(({ id }) => id) } } });

        await resetCreditsIfNeeded(account.id);
        const { creditsResetAt, cardHash, ...user } = await prisma.user.update({
            where: { id: account.id },
            data: { loginCount: { increment: 1 }, lastLoginAt: now },
            select: {
                id: true, username: true, role: true, status: true, credits: true, library: true,
                creditsResetAt: true, cardHash: true,
            },
        });

        const token = await signToken(
            { userId: user.id, username: user.username, role: user.role, library, jti, home: true, remembered },
            expiresAt
        );
        const response = NextResponse.json({
            token,
            user: { ...user, creditsRenewAt: renewalIso(creditsResetAt), cardholder: cardHash !== null },
        });
        const secure = process.env.NODE_ENV === 'production' && request.nextUrl.protocol === 'https:';
        response.cookies.set(HOME_ACCESS_COOKIE, await createHomeAccessCookieValue(expiresAt), {
            httpOnly: true, sameSite: 'lax', secure, path: '/', expires: expiresAt,
        });
        response.cookies.set(HOME_LIBRARY_COOKIE, libraryNameToUrlSlug(library), {
            httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: 60 * 60 * 24 * 365,
        });
        return response;
    } catch (error) {
        console.error('Home sign-in error:', error instanceof Error ? error.message : 'unknown');
        return refuse(500, 'Something went wrong. Please try again.');
    }
}
