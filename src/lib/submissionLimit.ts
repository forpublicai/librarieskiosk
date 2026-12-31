import 'server-only';
import { NextRequest, NextResponse } from 'next/server';

// Short, bounded per-instance windows. Keep the limit generous for kiosks
// behind a shared library connection and never attach the address to answers.
const buckets = new Map<string, { count: number; until: number }>();

export function limitSubmission(request: NextRequest, kind: 'signup' | 'survey') {
    const address = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() || 'local';
    const key = `${kind}:${address}`;
    const now = Date.now();
    const bucket = buckets.get(key);
    if (!bucket || bucket.until <= now) {
        if (buckets.size >= 4096) buckets.delete(buckets.keys().next().value!);
        buckets.set(key, { count: 1, until: now + 60_000 });
        return null;
    }
    if (++bucket.count <= 20) return null;
    return NextResponse.json(
        { error: 'Too many submissions. Please wait a minute and try again.' },
        { status: 429, headers: { 'Retry-After': String(Math.ceil((bucket.until - now) / 1000)) } }
    );
}
