export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAuthResult } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { PoolTransferError, transferPoolCredits } from '@/lib/credits';

// GET /api/admin/credit-requests — list pending requests for admin's library
export async function GET(request: NextRequest) {
    const authResult = await requireAdmin(request);
    if (!isAuthResult(authResult)) return authResult;

    const admin = await prisma.user.findUnique({
        where: { id: authResult.user.userId },
        select: { library: true },
    });

    if (!admin) {
        return NextResponse.json({ error: 'Admin not found' }, { status: 404 });
    }

    const isSystemAdmin = admin.library === 'System';

    const requests = await prisma.creditRequest.findMany({
        where: {
            status: 'PENDING',
            user: {
                role: { not: 'GUEST' },
                library: isSystemAdmin ? undefined : admin.library,
            },
        },
        include: {
            user: {
                select: { id: true, username: true, credits: true, library: true },
            },
        },
        orderBy: { createdAt: 'desc' },
    });

    return NextResponse.json({ requests });
}

// PATCH /api/admin/credit-requests — approve or decline
export async function PATCH(request: NextRequest) {
    const authResult = await requireAdmin(request);
    if (!isAuthResult(authResult)) return authResult;

    try {
        const { requestId, action } = await request.json();

        if (!requestId || !action || !['APPROVED', 'DECLINED'].includes(action)) {
            return NextResponse.json(
                { error: 'requestId and action (APPROVED/DECLINED) are required' },
                { status: 400 }
            );
        }

        const creditReq = await prisma.creditRequest.findUnique({
            where: { id: requestId, user: { role: { not: 'GUEST' } } },
            include: { user: { select: { id: true, library: true } } },
        });

        if (!creditReq) {
            return NextResponse.json({ error: 'Request not found' }, { status: 404 });
        }

        // Verify admin owns this library
        const admin = await prisma.user.findUnique({
            where: { id: authResult.user.userId },
            select: { library: true },
        });

        if (!admin) {
            return NextResponse.json({ error: 'Admin not found' }, { status: 404 });
        }

        if (admin.library !== 'System' && creditReq.user.library !== admin.library) {
            return NextResponse.json({ error: 'Cannot manage requests from another library' }, { status: 403 });
        }

        const updated = await prisma.$transaction(async (tx) => {
            const [claimed] = await tx.creditRequest.updateManyAndReturn({
                where: { id: requestId, status: 'PENDING', userId: creditReq.userId },
                data: { status: action },
            });
            if (!claimed) throw new PoolTransferError('This request has already been handled.', 409);
            if (action === 'APPROVED') {
                await transferPoolCredits(tx, admin.library, claimed.userId, claimed.amount);
            }
            return claimed;
        });

        return NextResponse.json({ request: updated });
    } catch (error) {
        if (error instanceof PoolTransferError) {
            return NextResponse.json({ error: error.message }, { status: error.status });
        }
        console.error('Handle credit request error:', error);
        return NextResponse.json({ error: 'Failed to handle request' }, { status: 500 });
    }
}
