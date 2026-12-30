import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/db';
import { comparePassword, hashPassword, requireAuth, requireActiveSession, signToken } from '@/lib/auth';
import { hashSecurityAnswer } from '@/lib/security';
import { limitGeneration, pruneRateLimits, takeLimit } from '@/lib/rateLimit';
import { POST as login } from '@/app/api/auth/login/route';
import { POST as lookup } from '@/app/api/auth/forgot-password/lookup/route';
import { POST as reset } from '@/app/api/auth/forgot-password/reset/route';
import { POST as change } from '@/app/api/auth/change-password/route';

vi.mock('server-only', () => ({}));
vi.hoisted(() => vi.stubEnv('JWT_SECRET', 'local-test-key'));

function request(body: object, headers: Record<string, string> = {}) {
    return new NextRequest('https://example.test', { method: 'POST', headers, body: JSON.stringify(body) });
}

// ./prove supplies the PostgreSQL tools. Never connect to a developer database.
const havePostgres = spawnSync('initdb', ['--version']).status === 0;
describe.skipIf(!havePostgres && !process.env.CI)('PostgreSQL limits and recovery', () => {
    let dir: string;
    beforeAll(() => {
        dir = mkdtempSync('/tmp/kiosk-limits-');
        const db = `${dir}/db`;
        execFileSync('initdb', ['-D', db, '-U', 'kiosk', '-A', 'trust', '--no-sync', '-E', 'UTF8', '--locale=C']);
        execFileSync('pg_ctl', ['-D', db, '-l', `${dir}/log`, '-o', `-h '' -k ${dir}`, '-w', 'start']);
        vi.stubEnv('DATABASE_URL', `postgresql://kiosk@localhost/postgres?host=${encodeURIComponent(dir)}`);
        execFileSync('node_modules/.bin/prisma', ['migrate', 'deploy']);
    }, 30_000);

    afterAll(async () => {
        if (existsSync(`${dir}/db/postmaster.pid`)) {
            await prisma.$disconnect();
            execFileSync('pg_ctl', ['-D', `${dir}/db`, '-m', 'fast', '-w', 'stop']);
        }
        if (dir) rmSync(dir, { recursive: true });
    });

    beforeEach(async () => {
        vi.stubEnv('VERCEL', undefined);
        await prisma.rateLimit.deleteMany();
        await prisma.activeSession.deleteMany();
        await prisma.user.deleteMany();
    });

    it('allows exactly the quota under concurrency, then starts a fresh fixed window', async () => {
        const take = () => takeLimit('example', 5, 60);
        const results = await Promise.all(Array.from({ length: 16 }, take));
        expect(results.filter(r => r.allowed)).toHaveLength(5);
        expect(new Set(results.map(r => r.count)).size).toBe(16);
        const first = await prisma.rateLimit.findFirstOrThrow();
        expect(first.key).toMatch(/^[a-f0-9]{64}$/);
        expect((await take()).retryAfterSec).toBeGreaterThan(0);
        expect((await prisma.rateLimit.findFirstOrThrow()).resetAt).toEqual(first.resetAt);
        await prisma.rateLimit.updateMany({ data: { resetAt: new Date(0) } });
        expect(await take()).toMatchObject({ allowed: true, count: 1 });
        expect(await pruneRateLimits()).toBe(0);
        await prisma.rateLimit.updateMany({ data: { resetAt: new Date(0) } });
        expect(await pruneRateLimits()).toBe(1);
    });

    it('limits a burst in one session independently of another session', async () => {
        const user = { role: 'PATRON' as const, username: 'reader', userId: 'p', library: 'North', jti: 'first' };
        for (let i = 0; i < 20; i++) expect(await limitGeneration(user)).toBeNull();
        const blocked = await limitGeneration(user);
        expect(blocked?.status).toBe(429);
        expect(Number(blocked?.headers.get('Retry-After'))).toBeGreaterThan(0);
        expect(await limitGeneration({ ...user, jti: 'second' })).toBeNull();
    });

    it('shares guest and live guide limits across sessions while isolating libraries', async () => {
        const guest = { role: 'GUEST' as const, username: 'guest', userId: 'g', library: 'North', jti: 'first' };
        for (const guide of [false, true]) {
            expect(await limitGeneration(guest, guide)).toBeNull();
            await prisma.rateLimit.updateMany({ data: { count: guide ? 250 : 1000 } });
            expect((await limitGeneration({ ...guest, jti: 'second' }, guide))?.status).toBe(429);
            expect(await limitGeneration({ ...guest, jti: 'third', library: 'South' }, guide)).toBeNull();
        }
        const patron = { ...guest, role: 'PATRON' as const, userId: 'reader', jti: 'fourth' };
        await prisma.rateLimit.updateMany({ data: { count: 500 } });
        expect((await limitGeneration(patron, true))?.status).toBe(429);
    });

    it.each([
        ['login', login, { password: 'wrong' }, 10, 401],
        ['lookup', lookup, {}, 10, 200],
        ['reset', reset, { answer: 'wrong', newPassword: 'changed' }, 5, 401],
    ] as const)('throttles %s for a normalized account', async (_, post, data, limit, status) => {
        for (let i = 0; i < limit; i++) {
            expect((await post(request({ username: ' Reader ', ...data }))).status).toBe(status);
        }
        const blocked = await post(request({ username: 'reader', ...data }));
        expect(blocked.status).toBe(429);
        expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0);
        expect((await post(request({ username: 'different', ...data }))).status).toBe(status);
    });

    it('clears the account on success but keeps the trusted address limit', async () => {
        const credentials = { username: 'reader', password: 'password' };
        const headers = { 'x-vercel-forwarded-for': '192.0.2.1' };
        await prisma.user.create({ data: { username: 'reader', passwordHash: hashPassword('password') } });
        expect((await login(request({ ...credentials, password: 'incorrect' }, headers))).status).toBe(401);
        expect(await prisma.rateLimit.count()).toBe(1);
        vi.stubEnv('VERCEL', '1');
        expect((await login(request(credentials, headers))).status).toBe(200);
        expect(await prisma.rateLimit.count()).toBe(1);
        await prisma.rateLimit.updateMany({ data: { count: 60 } });
        expect((await login(request({ ...credentials, username: 'other' }, headers))).status).toBe(429);
    });

    it.each(['reset', 'change'])('revokes all patron sessions on password %s', async action => {
        const user = await prisma.user.create({ data: {
            username: 'reader', status: 'APPROVED', passwordHash: hashPassword('original'), securityAnswerHash: hashSecurityAnswer('yes'),
        } });
        const identity = { userId: user.id, library: user.library, jti: 'first' };
        await prisma.activeSession.createMany({ data: [identity, { ...identity, jti: 'second' }] });
        const token = await signToken({ ...identity, role: 'PATRON', username: user.username });
        const signed = request({ currentPassword: 'original', newPassword: 'changed' }, { authorization: `Bearer ${token}` });
        expect(await requireAuth(signed)).toHaveProperty('user');
        const response = action === 'change' ? await change(signed)
            : await reset(request({ username: 'Reader', answer: 'yes', newPassword: 'changed' }));
        expect(response.status).toBe(200);
        expect(comparePassword('changed', (await prisma.user.findFirstOrThrow()).passwordHash)).toBe(true);
        expect(await prisma.activeSession.count()).toBe(0);
        expect(await prisma.rateLimit.count()).toBe(0);
        expect(await requireAuth(signed)).toHaveProperty('status', 401);
        expect(await requireActiveSession(signed)).toHaveProperty('status', 401);
    });
});
