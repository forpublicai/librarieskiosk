import { jwtVerify } from 'jose';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { kioskSlug } from '@/lib/kioskAccess';
import { middleware } from './middleware';

vi.mock('server-only', () => ({}));

const token = 'test-device-token';
const url = 'https://kiosk.example/chat';

describe('configured kiosk gate', () => {
    beforeEach(() => {
        vi.stubEnv('JWT_SECRET', 'signing-key');
        vi.stubEnv('KIOSK_LIBRARY_TOKENS', undefined);
        vi.stubEnv('KIOSK_ACCESS_TOKEN', token);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('allows a public health read without granting kiosk access', async () => {
        const response = await middleware(new NextRequest('https://kiosk.example/api/health'));
        expect(response.headers.get('x-middleware-next')).toBe('1');
        expect(response.headers.has('set-cookie')).toBe(false);
    });

    it.each([
        ['GET', '/'],
        ['GET', '/api/auth/me'],
        ['GET', '/api/health/details'],
        ['GET', '/api/healthcheck'],
        ['POST', '/api/health'],
        ['HEAD', '/api/health'],
    ])('rejects a forged cookie on %s %s', async (method, path) => {
        const request = new NextRequest(new URL(path, url), {
            method, headers: { cookie: 'kiosk_access=true' },
        });
        expect((await middleware(request)).status).toBe(403);
    });

    it.each([
        new NextRequest(url),
        new NextRequest(url, { headers: { cookie: 'kiosk_access=true' } }),
        new NextRequest(`${url}?access=wrong`),
    ])('blocks unauthorized request %#', async (request) => {
        expect((await middleware(request)).status).toBe(403);
    });

    it('strips the access token and issues a signed cookie that unlocks the next request', async () => {
        const redirect = await middleware(new NextRequest(`${url}?access=${token}`));
        expect(redirect.status).toBe(307);
        expect(redirect.headers.get('location')).toBe(url);
        const cookie = redirect.cookies.get('kiosk_access');
        expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 8 * 3600 });

        const key = new TextEncoder().encode(`kiosk_access:v2:signing-key:${token}`);
        const { payload } = await jwtVerify(cookie!.value, key, {
            algorithms: ['HS256'],
            audience: 'kiosk_access',
        });
        expect(payload.exp! - payload.iat!).toBe(8 * 3600);

        const next = new NextRequest(url);
        next.cookies.set('kiosk_access', cookie!.value);
        expect((await middleware(next)).headers.get('x-middleware-next')).toBe('1');
    });

    it.each(['test-device-token', 'branch-only'])('scopes a shared or specific start URL (%s)', async access => {
        vi.stubEnv('KIOSK_LIBRARY_TOKENS', '{"pottsboro_tx":"branch-only"}');
        const start = await middleware(new NextRequest(`https://kiosk.example/l/Pottsboro-TX?access=${access}`));
        expect(start.status).toBe(307);
        const next = new NextRequest(url);
        next.cookies.set('kiosk_access', start.cookies.get('kiosk_access')!.value);
        next.cookies.set('kiosk_library', 'salem_city_ut');
        expect(await kioskSlug(next.cookies)).toBe('pottsboro_tx');
        vi.stubEnv('JWT_SECRET', 'different-secret');
        expect((await middleware(next)).status).toBe(403);
        expect(await kioskSlug(next.cookies)).toBeUndefined();
    });

    it('keeps a bare shared start URL unscoped', async () => {
        const start = await middleware(new NextRequest(`https://kiosk.example/?access=${token}`));
        expect(start.status).toBe(307);
        const next = new NextRequest(url);
        next.cookies.set('kiosk_access', start.cookies.get('kiosk_access')!.value);
        next.cookies.set('kiosk_library', 'salem_city_ut');
        expect(await kioskSlug(next.cookies)).toBeUndefined();
    });

    it('accepts map-only access only at the configured library', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('KIOSK_ACCESS_TOKEN', '');
        vi.stubEnv('KIOSK_LIBRARY_TOKENS', '{"pottsboro_tx":"branch-only"}');
        const start = (path: string) => middleware(new NextRequest(`http://kiosk.example${path}?access=branch-only`));
        expect((await start('/')).status).toBe(403);
        expect((await start('/l/salem_city_ut')).status).toBe(403);
        const redirect = await start('/l/pottsboro_tx');
        expect(redirect.cookies.get('kiosk_access')?.secure).toBe(true);
        const next = new NextRequest(url);
        next.cookies.set('kiosk_access', redirect.cookies.get('kiosk_access')!.value);
        expect((await middleware(next)).status).toBe(200);
        expect(await kioskSlug(next.cookies)).toBe('pottsboro_tx');
    });

    it.each([undefined, 'invalid', '{}', '{"pottsboro_tx":""}'])('fails closed without usable production tokens (%s)', async raw => {
        vi.stubEnv('KIOSK_ACCESS_TOKEN', undefined);
        vi.stubEnv('KIOSK_LIBRARY_TOKENS', raw);
        vi.stubEnv('NODE_ENV', 'production');
        expect((await middleware(new NextRequest(url))).status).toBe(503);
        vi.stubEnv('NODE_ENV', 'test');
        vi.stubEnv('VERCEL', '1');
        expect((await middleware(new NextRequest(url))).status).toBe(503);
        vi.stubEnv('VERCEL', undefined);
        expect((await middleware(new NextRequest(url))).status).toBe(200);
    });
});
