export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withSurveyLibrary } from '@/lib/surveyLibrary';
import { prisma } from '@/lib/db';
import { NO_SEAT, signToken } from '@/lib/auth';
import { renewalIso, resetCreditsIfNeeded } from '@/lib/credits';
import { guestUsernameForLibrary } from '@/lib/library';
import { kioskSlug } from '@/lib/kioskAccess';
import { libraryForSlug } from '@/lib/kioskLibrary';

// Guests share credits within the signed library. Usage excludes prompts and conversations.
export async function POST(request: NextRequest) {
    try {
        const library = await libraryForSlug(await kioskSlug(request.cookies));
        let guest = library ? await prisma.user.findUnique({
            where: { username: guestUsernameForLibrary(library) },
        }) : null;

        // Preserve shared guest access for bare URLs and libraries awaiting seed.
        if (!guest) {
            if (library) console.warn('[guest login] No dedicated guest account for', library);
            guest = await prisma.user.findUnique({ where: { username: 'guest' } });
        }

        if (!guest) {
            return NextResponse.json(
                { error: 'Guest account not configured. Please run database seed.' },
                { status: 500 }
            );
        }

        if (guest.role !== 'GUEST' || guest.status !== 'APPROVED') {
            return NextResponse.json({ error: 'Guest account unavailable' }, { status: 403 });
        }

        const jti = crypto.randomUUID();
        await resetCreditsIfNeeded(guest.id);

        const loggedInGuest = await prisma.user.update({
            where: { id: guest.id },
            data: {
                sessions: { create: { jti, library: NO_SEAT } },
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

        // Issue token for the resolved guest account
        const token = await signToken({
            userId: loggedInGuest.id,
            username: loggedInGuest.username,
            role: loggedInGuest.role,
            library: loggedInGuest.library,
            jti,
        });

        const response = NextResponse.json({
            token,
            user: {
                id: loggedInGuest.id,
                username: loggedInGuest.username,
                role: loggedInGuest.role,
                status: loggedInGuest.status,
                credits: loggedInGuest.credits,
                library: loggedInGuest.library,
                creditsRenewAt: renewalIso(loggedInGuest.creditsResetAt),
            },
        });
        return await withSurveyLibrary(response, loggedInGuest.library);
    } catch (error) {
        console.error('Guest login error:', error);
        return NextResponse.json(
            { error: 'Failed to access guest account' },
            { status: 500 }
        );
    }
}
