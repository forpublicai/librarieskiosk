export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { verifyToken } from '@/lib/auth';

export async function POST(request: NextRequest) {
    try {
        const authHeader = request.headers.get('Authorization');
        const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
        if (!token) {
            return NextResponse.json({ ok: true });
        }

        let payload;
        try {
            payload = await verifyToken(token);
        } catch {
            return NextResponse.json({ ok: true });
        }

        const { jti, userId, role } = payload;
        if (!jti || !userId) return NextResponse.json({ ok: true });

        const revoke = prisma.activeSession.deleteMany({ where: { jti } });
        if (role === 'GUEST') {
            // The visit may already have timed out. Keep outstanding holds for the sweep.
            await prisma.$transaction([
                revoke,
                prisma.mediaSession.deleteMany({
                    where: { userId, id: { startsWith: `guest-${jti}-` }, heldCredits: null },
                }),
            ]);
        } else {
            await revoke;
        }
        return NextResponse.json({ ok: true });
    } catch (error) {
        console.error('Logout error:', error);
        return NextResponse.json({ error: 'Logout failed' }, { status: 500 });
    }
}
