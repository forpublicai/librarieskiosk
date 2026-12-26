export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { parseSurvey } from '@/lib/survey';

/**
 * POST /api/survey
 *
 * Stores one anonymous survey. It takes no session token on purpose: the exit
 * survey opens after logout has finished, and a token would tie the answers to
 * a patron. The kiosk access gate in middleware.ts still applies.
 */
export async function POST(request: NextRequest) {
    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const result = parseSurvey(body);
    if ('error' in result) return NextResponse.json(result, { status: 400 });

    // Keep only the hour. An exact time could be matched to a login or usage row.
    const submittedAt = new Date();
    submittedAt.setUTCMinutes(0, 0, 0);

    try {
        await prisma.surveyResponse.create({ data: { ...result.survey, submittedAt } });
        return NextResponse.json({ ok: true }, { status: 201 });
    } catch (error) {
        // Log the kind of failure only. A Prisma message can quote the answers.
        console.error('Survey save failed:', error instanceof Error ? error.name : 'unknown error');
        return NextResponse.json({ error: 'Failed to save survey' }, { status: 500 });
    }
}
