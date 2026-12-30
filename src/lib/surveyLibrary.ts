import 'server-only';
import { SignJWT, jwtVerify } from 'jose';
import type { NextRequest, NextResponse } from 'next/server';
import { KIOSK_ACCESS_COOKIE, kioskSlug } from '@/lib/kioskAccess';
import { libraryForSlug } from '@/lib/kioskLibrary';

// The exit survey opens after logout. Sign just the library, with a separate
// key from login tokens and no user, session, or device identifier.
function key() {
    if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is required');
    return new TextEncoder().encode(`survey-library:v1:${process.env.JWT_SECRET}`);
}

export async function withSurveyLibrary(
    response: NextResponse, library: string, scope: 'visit' | 'kiosk' = 'visit'
) {
    const cookie = `survey_${scope}`;
    const value = await new SignJWT({ library })
        .setProtectedHeader({ alg: 'HS256' })
        .setAudience(cookie)
        .setExpirationTime('8h')
        .sign(key());
    response.cookies.set(cookie, value, {
        httpOnly: true, sameSite: 'lax', path: '/api/survey', maxAge: 8 * 3600,
    });
    return response;
}

export async function surveyLibrary(request: NextRequest, visit?: string | null) {
    // A visit name only selects a matching signed visit. An anonymous button
    // on the sign-in page must not inherit the previous visitor's branch.
    for (const cookie of visit && visit !== 'Guest' ? ['survey_visit', 'survey_kiosk'] : ['survey_kiosk']) {
        // A fresh bare start must also override any earlier survey kiosk cookie.
        if (cookie === 'survey_kiosk' && request.cookies.has(KIOSK_ACCESS_COOKIE)) {
            return libraryForSlug(await kioskSlug(request.cookies));
        }
        const value = request.cookies.get(cookie)?.value;
        if (!value) continue;
        const verified = await jwtVerify(value, key(), { audience: cookie, algorithms: ['HS256'] }).catch(() => null);
        const library = verified?.payload.library;
        if (typeof library === 'string' && (cookie === 'survey_kiosk' || library === visit)) return library;
    }
    return null;
}
