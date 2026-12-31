export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { isAuthResult, requireSession } from '@/lib/auth';

// Older clients also send this request. Logout already cleans up an ended visit.
export async function POST(request: NextRequest) {
    const token = (await request.json().catch(() => null))?.token;
    if (!token || typeof token !== 'string') {
        return NextResponse.json({ error: 'Token is required' }, { status: 400 });
    }
    const auth = await requireSession(token);
    if (!isAuthResult(auth)) {
        return auth.status === 401 ? NextResponse.json({ cleaned: 0 }) : auth;
    }
    if (auth.user.role !== 'GUEST') {
        return NextResponse.json({ error: 'Cleanup only allowed for guest sessions' }, { status: 403 });
    }

    const result = await prisma.mediaSession.deleteMany({
        where: {
            userId: auth.user.userId,
            id: { startsWith: `guest-${auth.user.jti}-` },
            heldCredits: null,
        },
    });
    return NextResponse.json({ cleaned: result.count });
}
