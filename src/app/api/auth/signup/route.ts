export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { withSurveyLibrary } from '@/lib/surveyLibrary';
import { limitSubmission } from '@/lib/submissionLimit';
import { prisma } from '@/lib/db';
import { hashPassword, NO_SEAT, signToken } from '@/lib/auth';
import { hashSecurityAnswer, isValidSecurityQuestion, normalizeSecurityAnswer } from '@/lib/security';
import { kioskSlug } from '@/lib/kioskAccess';
import { libraryForSlug } from '@/lib/kioskLibrary';
import { renewalIso } from '@/lib/credits';

export async function POST(request: NextRequest) {
    try {
        const { username, password, library, securityQuestion, securityAnswer } = await request.json();

        if (!username || !password || !library) {
            return NextResponse.json(
                { error: 'Username, password, and library are required' },
                { status: 400 }
            );
        }

        if (!securityQuestion || !securityAnswer) {
            return NextResponse.json(
                { error: 'Security question and answer are required' },
                { status: 400 }
            );
        }

        if (!isValidSecurityQuestion(securityQuestion)) {
            return NextResponse.json(
                { error: 'Invalid security question' },
                { status: 400 }
            );
        }

        if (normalizeSecurityAnswer(securityAnswer).length < 2) {
            return NextResponse.json(
                { error: 'Security answer must contain at least 2 characters' },
                { status: 400 }
            );
        }

        // Validate username
        const trimmedUsername = username.trim().toLowerCase();
        if (trimmedUsername.length < 3 || trimmedUsername.length > 30) {
            return NextResponse.json(
                { error: 'Username must be 3–30 characters' },
                { status: 400 }
            );
        }
        if (!/^[a-z0-9_]+$/.test(trimmedUsername)) {
            return NextResponse.json(
                { error: 'Username can only contain letters, numbers, and underscores' },
                { status: 400 }
            );
        }

        // Validate password
        if (password.length < 6) {
            return NextResponse.json(
                { error: 'Password must be at least 6 characters' },
                { status: 400 }
            );
        }

        // Validate library
        const trimmedLibrary = library.trim();
        const slug = await kioskSlug(request.cookies);
        if (slug && await libraryForSlug(slug) !== trimmedLibrary) {
            return NextResponse.json({ error: 'Please use this kiosk’s library.' }, { status: 403 });
        }
        if (!slug && !await prisma.library.findUnique({ where: { name: trimmedLibrary } })) {
            return NextResponse.json(
                { error: 'Please select a valid library' },
                { status: 400 }
            );
        }

        const limited = limitSubmission(request, 'signup');
        if (limited) return limited;

        // Keep the actionable conflict message so patrons can choose another name.
        const existing = await prisma.user.findUnique({
            where: { username: trimmedUsername },
        });
        if (existing) {
            return NextResponse.json(
                { error: 'Username is already taken' },
                { status: 409 }
            );
        }

        const jti = crypto.randomUUID();
        const loggedInUser = await prisma.user.create({
            data: {
                username: trimmedUsername,
                passwordHash: hashPassword(password),
                library: trimmedLibrary,
                role: 'PATRON',
                credits: 100,
                securityQuestion,
                securityAnswerHash: hashSecurityAnswer(securityAnswer),
                sessions: { create: { jti, library: NO_SEAT } },
                loginCount: 1,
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

        // Auto-login: return token
        const token = await signToken({
            userId: loggedInUser.id,
            username: loggedInUser.username,
            role: loggedInUser.role,
            library: loggedInUser.library,
            jti,
        });

        const response = NextResponse.json({
            token,
            user: {
                id: loggedInUser.id,
                username: loggedInUser.username,
                role: loggedInUser.role,
                status: loggedInUser.status,
                credits: loggedInUser.credits,
                library: loggedInUser.library,
                creditsRenewAt: renewalIso(loggedInUser.creditsResetAt),
            },
        }, { status: 201 });
        return await withSurveyLibrary(response, loggedInUser.library);
    } catch (error) {
        console.error('Signup error:', error);
        return NextResponse.json(
            { error: 'Internal server error' },
            { status: 500 }
        );
    }
}
