export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { verifyToken } from '@/lib/auth';
import { HOME_ACCESS_COOKIE } from '@/lib/homeAccess';

export async function POST(request: NextRequest) {
    try {
        const authHeader = request.headers.get('Authorization');
        const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
        if (!token) {
            return NextResponse.json({ ok: true });
        }

        let jti: string | undefined;
        try {
            const payload = await verifyToken(token);
            jti = payload.jti;
        } catch {
            return NextResponse.json({ ok: true });
        }

        if (jti) {
            await prisma.activeSession.deleteMany({ where: { jti } });
        }
        const response = NextResponse.json({ ok: true });
        response.cookies.delete(HOME_ACCESS_COOKIE);
        return response;
    } catch (error) {
        console.error('Logout error:', error);
        return NextResponse.json({ ok: true });
    }
}
