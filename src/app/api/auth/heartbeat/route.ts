export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { requireActiveSession, isAuthResult } from '@/lib/auth';

export async function POST(request: NextRequest) {
    const result = await requireActiveSession(request, true);
    if (!isAuthResult(result)) return result;
    return new NextResponse(null, { status: 204 });
}
