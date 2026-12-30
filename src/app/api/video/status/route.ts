export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { requireActiveSession, isAuthResult } from '@/lib/auth';
import { pollVideoStatus, getNanogptKey } from '@/lib/nanogpt';
import { isR2Enabled } from '@/lib/env';
import { finalizeVideoUpload } from '@/lib/mediaPersistence';
import { settleCreditHold } from '@/lib/credits';
import { prisma } from '@/lib/db';

const paidStatuses = ['PAID', 'UPLOADING', 'UPLOADED'];

export async function GET(request: NextRequest) {
    const authResult = await requireActiveSession(request);
    if (!isAuthResult(authResult)) return authResult;

    const runId =
        request.nextUrl.searchParams.get('runId') ||
        request.nextUrl.searchParams.get('requestId') ||
        request.nextUrl.searchParams.get('id');
    if (!runId) {
        return NextResponse.json({ error: 'runId is required' }, { status: 400 });
    }

    const { userId, library, role, jti } = authResult.user;
    const isGuest = role === 'GUEST';
    const notFound = () => NextResponse.json({ error: 'Video not found' }, { status: 404 });

    try {
        const row = await prisma.mediaSession.findFirst({
            where: {
                providerRunId: runId, userId, mode: 'video',
                ...(isGuest ? { id: { startsWith: `guest-${jti}-` } } : {}),
            },
            select: { id: true, storageStatus: true, heldCredits: true },
        });
        // Legacy PENDING rows with a cleared hold may already have been refunded.
        if (!row) return notFound();
        const pending = row.storageStatus === 'PENDING' && row.heldCredits !== null;
        if (!pending && !paidStatuses.includes(row.storageStatus)) return notFound();

        const apiKey = getNanogptKey(library);
        const status = await pollVideoStatus(runId, apiKey);
        const normalized = status.status.toUpperCase();
        if (normalized !== 'COMPLETED') {
            if (normalized === 'FAILED' || normalized === 'CANCELED') {
                await settleCreditHold(row.id, 'refund');
            }
            return NextResponse.json({ ...status, videoUrl: undefined, ...(isGuest ? { ephemeral: true } : {}) });
        }

        // Settle before publishing any URL or starting an upload. A concurrent
        // sweep may have refunded the hold while the provider was responding.
        if (row.heldCredits !== null && !await settleCreditHold(row.id, 'burn')) {
            const paid = await prisma.mediaSession.findUnique({
                where: { id: row.id, storageStatus: { in: paidStatuses } },
                select: { id: true },
            });
            if (!paid) return notFound();
        }

        if (isGuest || !status.videoUrl) {
            return NextResponse.json({ ...status, ...(isGuest ? { ephemeral: true } : {}) });
        }
        if (!isR2Enabled()) {
            await prisma.mediaSession.updateMany({
                where: { id: row.id, storageStatus: 'PAID' },
                data: { sourceProviderUrl: status.videoUrl, resultUrl: status.videoUrl },
            });
            return NextResponse.json({ ...status, mediaSessionId: row.id });
        }

        const finalized = await finalizeVideoUpload({ userId, mediaSessionId: row.id, providerVideoUrl: status.videoUrl, apiKey });
        if (!finalized.mediaSessionId) return notFound();
        return NextResponse.json({
            ...status,
            videoUrl: finalized.signedUrl ?? status.videoUrl,
            mediaSessionId: finalized.mediaSessionId,
            mimeType: finalized.mimeType,
            storageStatus: finalized.storageStatus,
        });
    } catch (error) {
        console.error('Video status error:', error);
        return NextResponse.json(
            { error: error instanceof Error ? error.message : 'Status check failed' },
            { status: 500 }
        );
    }
}
