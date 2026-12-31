export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAuthResult } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { renewalIso, resetLibraryPoolIfNeeded, PoolTransferError, transferPoolCredits } from '@/lib/credits';

// GET /api/admin/credit-pool — get library pool info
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

    const library = await resetLibraryPoolIfNeeded(admin.library);

    if (!library) {
        // System admins or admins without a library record — return synthetic pool
        return NextResponse.json({
            library: { name: admin.library, weeklyPool: 1750, poolRemaining: 1750, poolRenewAt: null },
        });
    }

    return NextResponse.json({ library: { ...library, poolRenewAt: renewalIso(library.poolResetAt) } });
}

// POST /api/admin/credit-pool — send credits from pool to a user
export async function POST(request: NextRequest) {
    const authResult = await requireAdmin(request);
    if (!isAuthResult(authResult)) return authResult;

    try {
        const { userId, amount, expectedPool } = await request.json();

        if (typeof userId !== 'string' || !Number.isSafeInteger(amount) || amount <= 0 || amount > 2147483647 ||
            (expectedPool !== undefined && !Number.isSafeInteger(expectedPool))) {
            return NextResponse.json(
                { error: 'userId and positive amount are required' },
                { status: 400 }
            );
        }

        const admin = await prisma.user.findUnique({
            where: { id: authResult.user.userId },
            select: { library: true },
        });

        if (!admin) {
            return NextResponse.json({ error: 'Admin not found' }, { status: 404 });
        }

        // Verify target user belongs to admin's library
        const targetUser = await prisma.user.findUnique({
            where: { id: userId },
            select: { library: true },
        });

        if (!targetUser) {
            return NextResponse.json({ error: 'User not found' }, { status: 404 });
        }

        if (admin.library !== 'System' && targetUser.library !== admin.library) {
            return NextResponse.json({ error: 'Cannot send credits to users from another library' }, { status: 403 });
        }

        const transfer = await prisma.$transaction((tx) =>
            transferPoolCredits(tx, admin.library, userId, amount, expectedPool)
        );
        return NextResponse.json(transfer);
    } catch (error) {
        if (error instanceof PoolTransferError) {
            return NextResponse.json({ error: error.message }, { status: error.status });
        }
        console.error('Send credits error:', error);
        return NextResponse.json({ error: 'Failed to send credits' }, { status: 500 });
    }
}
