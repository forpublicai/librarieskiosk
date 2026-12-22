import { jwtVerify } from 'jose';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { middleware } from './middleware';

vi.mock('server-only', () => ({}));

const token = 'test-device-token';
const url = 'https://kiosk.example/chat';

describe('configured kiosk gate', () => {
    beforeEach(() => {
        vi.stubEnv('KIOSK_ACCESS_TOKEN', token);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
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
        expect(cookie).toMatchObject({ httpOnly: true, path: '/', maxAge: 8 * 3600 });

        const key = new TextEncoder().encode(`kiosk_access:v1:${token}`);
        const { payload } = await jwtVerify(cookie!.value, key, {
            algorithms: ['HS256'],
            audience: 'kiosk_access',
        });
        expect(payload.exp! - payload.iat!).toBe(8 * 3600);

        const next = new NextRequest(url);
        next.cookies.set('kiosk_access', cookie!.value);
        expect((await middleware(next)).headers.get('x-middleware-next')).toBe('1');
    });
});
