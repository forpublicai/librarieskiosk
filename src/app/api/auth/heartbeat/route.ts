export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthResult, touchPatronSession } from '@/lib/auth';

export async function POST(request: NextRequest) {
    const result = await requireAuth(request);
    if (!isAuthResult(result)) return result;
    const { user } = result;

    if (user.role === 'PATRON' && await touchPatronSession(user) === 'EXPIRED') {
        return NextResponse.json(
            { error: 'Session expired', code: 'SESSION_EXPIRED' },
            { status: 401 }
        );
    }
    return new NextResponse(null, { status: 204 });
}
