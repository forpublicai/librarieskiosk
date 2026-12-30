export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { DUMMY_BCRYPT_HASH } from '@/lib/security';
import { withSurveyLibrary } from '@/lib/surveyLibrary';
import { limitAuth, clearAuthLimits } from '@/lib/rateLimit';
import { prisma } from '@/lib/db';
import { comparePassword, NO_SEAT, signToken, SESSION_IDLE_MS } from '@/lib/auth';
import { renewalIso, resetCreditsIfNeeded, resetLibraryPoolIfNeeded } from '@/lib/credits';

export async function POST(request: NextRequest) {
    try {
        const { username, password } = await request.json();

        if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password) {
            return NextResponse.json(
                { error: 'Username and password are required' },
                { status: 400 }
            );
        }

        const normalized = username.trim().toLowerCase();
        const blocked = await limitAuth(request, 'login', normalized);
        if (blocked) return blocked;

        const user = await prisma.user.findUnique({
            where: { username: normalized },
        });

        const eligible = user && user.role !== 'GUEST';
        const matches = comparePassword(password, eligible ? user.passwordHash : DUMMY_BCRYPT_HASH);
        if (!eligible || !matches) {
            return NextResponse.json(
                { error: 'Invalid username or password' },
                { status: 401 }
            );
        }

        await clearAuthLimits(normalized, 'login');

        if (user.status === 'BANNED') {
            return NextResponse.json(
                { error: 'This account has been suspended.' },
                { status: 403 }
            );
        }

        const jti = crypto.randomUUID();

        const needsSeat = user.role === 'PATRON' && user.status === 'APPROVED';
        await resetCreditsIfNeeded(user.id);

        const login = {
            where: { id: user.id, passwordHash: user.passwordHash, status: user.status, role: user.role, library: user.library },
            data: {
                sessions: { create: { jti, library: needsSeat ? user.library : NO_SEAT } },
                loginCount: { increment: 1 },
                lastLoginAt: new Date(),
            },
            select: {
                id: true,
                username: true,
                role: true,
                status: true,
                credits: true,
                creditsResetAt: true,
                library: true,
            },
        } as const;

        const loggedInUser = needsSeat
            ? await prisma.$transaction(async (tx) => {
                // Serialize seat claims for this library, leaving other libraries independent.
                const [library] = await tx.$queryRaw<{ name: string; maxConcurrentSessions: number }[]>`
                    SELECT "name", "maxConcurrentSessions" FROM "Library"
                    WHERE "name" = ${user.library} FOR UPDATE
                `;
                if (!library) return null;

                const cutoff = new Date(Date.now() - SESSION_IDLE_MS);
                await tx.activeSession.deleteMany({
                    where: {
                        library: library.name,
                        OR: [{ lastActivity: { lt: cutoff } }, { user: { status: { not: 'APPROVED' } } }],
                    },
                });
                const active = await tx.activeSession.count({
                    where: { library: library.name, user: { role: 'PATRON', status: 'APPROVED' } },
                });
                if (active >= library.maxConcurrentSessions) return null;

                return tx.user.update(login);
            })
            : await prisma.user.update(login);

        if (!loggedInUser) {
            return NextResponse.json(
                {
                    error: 'Library at capacity, try again later or contact library admin.',
                    code: 'LIBRARY_AT_CAPACITY',
                },
                { status: 409 }
            );
        }

        const token = await signToken({
            userId: loggedInUser.id,
            username: loggedInUser.username,
            role: loggedInUser.role,
            library: loggedInUser.library,
            jti,
        });

        // Library admins see the library pool as their credit count.
        let displayCredits = loggedInUser.credits;
        let creditsRenewAt = renewalIso(loggedInUser.creditsResetAt);
        if (loggedInUser.role === 'ADMIN') {
            const library = await resetLibraryPoolIfNeeded(loggedInUser.library);
            if (library) {
                displayCredits = library.poolRemaining;
                creditsRenewAt = renewalIso(library.poolResetAt);
            }
        }

        const response = NextResponse.json({
            token,
            user: {
                id: loggedInUser.id,
                username: loggedInUser.username,
                role: loggedInUser.role,
                status: loggedInUser.status,
                credits: displayCredits,
                library: loggedInUser.library,
                creditsRenewAt,
            },
        });
        return await withSurveyLibrary(response, loggedInUser.library);
    } catch (error) {
        console.error('Login error:', error);
        return NextResponse.json(
            { error: 'Internal server error' },
            { status: 500 }
        );
    }
}
