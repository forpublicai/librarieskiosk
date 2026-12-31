export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { DUMMY_BCRYPT_HASH } from '@/lib/security';
import { withSurveyLibrary } from '@/lib/surveyLibrary';
import { prisma } from '@/lib/db';
import { comparePassword, signToken, SESSION_IDLE_MS } from '@/lib/auth';
import { renewalIso, resetCreditsIfNeeded, resetLibraryPoolIfNeeded } from '@/lib/credits';

export async function POST(request: NextRequest) {
    try {
        const { username, password } = await request.json();

        if (!username || typeof password !== 'string' || !password) {
            return NextResponse.json(
                { error: 'Username and password are required' },
                { status: 400 }
            );
        }

        const user = await prisma.user.findUnique({
            where: { username: String(username).trim().toLowerCase() },
        });

        const eligible = user && user.role !== 'GUEST';
        const matches = comparePassword(password, eligible ? user.passwordHash : DUMMY_BCRYPT_HASH);
        if (!eligible || !matches) {
            return NextResponse.json(
                { error: 'Invalid username or password' },
                { status: 401 }
            );
        }

        if (user.status === 'BANNED') {
            return NextResponse.json(
                { error: 'This account has been suspended.' },
                { status: 403 }
            );
        }

        const jti = crypto.randomUUID();

        if (user.role === 'PATRON' && user.status === 'APPROVED') {
            const admitted = await prisma.$transaction(async (tx) => {
                // Serialize seat claims for this library, leaving other libraries independent.
                const [library] = await tx.$queryRaw<{ name: string; maxConcurrentSessions: number }[]>`
                    SELECT "name", "maxConcurrentSessions" FROM "Library"
                    WHERE "name" = ${user.library} FOR UPDATE
                `;
                if (!library) return false;

                const cutoff = new Date(Date.now() - SESSION_IDLE_MS);
                await tx.activeSession.deleteMany({
                    where: {
                        library: library.name,
                        OR: [{ lastActivity: { lt: cutoff } }, { user: { status: { not: 'APPROVED' } } }],
                    },
                });
                const active = await tx.activeSession.count({ where: { library: library.name } });
                if (active >= library.maxConcurrentSessions) return false;

                await tx.activeSession.create({
                    data: { userId: user.id, library: library.name, jti },
                });
                return true;
            });

            if (!admitted) {
                return NextResponse.json(
                    {
                        error: 'Library at capacity, try again later or contact library admin.',
                        code: 'LIBRARY_AT_CAPACITY',
                    },
                    { status: 409 }
                );
            }
        }

        await resetCreditsIfNeeded(user.id);

        const loggedInUser = await prisma.user.update({
            where: { id: user.id },
            data: {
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
        });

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
