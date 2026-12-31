export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requirePersonalAuth, isAuthResult } from '@/lib/auth';
import { deleteObject } from '@/lib/storage';

// Only deletion is supported on this path. Reads use the list and URL routes.
export async function GET(request: NextRequest) {
    const authResult = await requirePersonalAuth(request);
    if (!isAuthResult(authResult)) return authResult;
    return new NextResponse(null, { status: 405, headers: { Allow: 'DELETE' } });
}

export async function DELETE(
    request: NextRequest,
    context: { params: Promise<{ id: string }> }
) {
    const authResult = await requirePersonalAuth(request);
    if (!isAuthResult(authResult)) return authResult;

    const { id } = await context.params;

    const session = await prisma.mediaSession.findUnique({
        where: { id },
        select: { userId: true, heldCredits: true, objectKey: true, thumbnailKey: true },
    });

    if (authResult.user.role === 'GUEST' || !session || session.userId !== authResult.user.userId) {
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    if (session.heldCredits !== null) {
        return NextResponse.json({ error: 'Video is still processing' }, { status: 409 });
    }
    await prisma.mediaSession.delete({ where: { id } });

    // Best-effort R2 cleanup after DB row is gone
    const keys = [session.objectKey, session.thumbnailKey].filter(Boolean) as string[];
    await Promise.allSettled(keys.map((key) => deleteObject(key)));

    return NextResponse.json({ success: true });
}
