export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { verifyToken } from '@/lib/auth';

// Compatibility endpoint for existing clients. Guest content lives in the
// tab. The only server rows are video holds on a shared account, which must
// survive logout until polling or the stale-hold sweep settles each one.
export async function POST(request: NextRequest) {
    const { token } = await request.json().catch(() => ({})) ?? {};
    if (!token || typeof token !== 'string') {
        return NextResponse.json({ error: 'Token is required' }, { status: 400 });
    }
    const payload = await verifyToken(token).catch(() => null);
    if (payload && payload.role !== 'GUEST') {
        return NextResponse.json({ error: 'Cleanup only allowed for guest sessions' }, { status: 403 });
    }
    return NextResponse.json({ cleaned: 0 });
}
