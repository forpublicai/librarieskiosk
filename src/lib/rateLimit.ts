import 'server-only';

import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { NextResponse } from 'next/server';
import type { TokenPayload } from '@/lib/auth';
import { prisma } from '@/lib/db';

function key(bucket: string) {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('JWT_SECRET env var is required');
    return createHmac('sha256', secret).update(`rate-limit:${bucket}`).digest('hex');
}

// A fixed window starts with the first request. Further attempts never extend it.
export async function takeLimit(bucket: string, limit: number, seconds: number) {
    const [row] = await prisma.$queryRaw<{ count: number; retryAfterSec: number }[]>`
        INSERT INTO "RateLimit" ("key", "count", "resetAt")
        VALUES (${key(bucket)}, 1, (CURRENT_TIMESTAMP(3) AT TIME ZONE 'UTC') + ${seconds} * interval '1 second')
        ON CONFLICT ("key") DO UPDATE SET
            "count" = CASE WHEN "RateLimit"."resetAt" <= (CURRENT_TIMESTAMP(3) AT TIME ZONE 'UTC')
                THEN 1 ELSE "RateLimit"."count" + 1 END,
            "resetAt" = CASE WHEN "RateLimit"."resetAt" <= (CURRENT_TIMESTAMP(3) AT TIME ZONE 'UTC')
                THEN EXCLUDED."resetAt" ELSE "RateLimit"."resetAt" END
        RETURNING "count", greatest(1, ceil(extract(epoch FROM
            "resetAt" - (CURRENT_TIMESTAMP(3) AT TIME ZONE 'UTC')))::int) AS "retryAfterSec"
    `;
    return { allowed: row.count <= limit, ...row };
}

export function pruneRateLimits() {
    return prisma.$executeRaw`DELETE FROM "RateLimit" WHERE "resetAt" <= (CURRENT_TIMESTAMP(3) AT TIME ZONE 'UTC')`;
}

async function check(bucket: string, limit: number, seconds: number) {
    const { allowed, retryAfterSec } = await takeLimit(bucket, limit, seconds);
    if (allowed) return null;
    const minutes = Math.ceil(retryAfterSec / 60);
    const wait = minutes > 60 ? `${Math.ceil(minutes / 60)} hours` : minutes === 1 ? 'a minute' : `${minutes} minutes`;
    return NextResponse.json(
        { error: `Too many requests. Please try again in ${wait}.` },
        { status: 429, headers: { 'Retry-After': String(retryAfterSec) } }
    );
}

type AuthAction = 'login' | 'lookup' | 'reset';

export async function limitAuth(request: Request, action: AuthAction, username: string) {
    // Only use the platform-supplied client address on Vercel.
    const ip = process.env.VERCEL === '1' && request.headers.get('x-vercel-forwarded-for')?.trim();
    if (ip && isIP(ip)) {
        const blocked = await check(`${action}:ip:${ip}`, 60, 900);
        if (blocked) return blocked;
    }
    return check(`${action}:account:${username}`, action === 'reset' ? 5 : 10, 900);
}

export function clearAuthLimits(username: string, ...actions: AuthAction[]) {
    const keys = actions.map(action => key(`${action}:account:${username}`));
    return prisma.rateLimit.deleteMany({ where: { key: { in: keys } } });
}

export async function limitGeneration(user: TokenPayload, guide = false) {
    const day = 86_400;
    const scope = guide ? 'guide' : 'generation';
    const guest = user.role === 'GUEST';
    const owner = guest ? `guest:${user.library}` : `user:${user.userId}`;
    const daily = guest ? (guide ? 250 : 1000) : (guide ? 100 : 500);
    return await check(`${scope}:session:${user.jti ?? user.userId}`, 20, 60)
        ?? await check(`${scope}:${owner}`, daily, day)
        ?? await check(`${scope}:library:${user.library}`, guide ? 500 : 3000, day);
}
