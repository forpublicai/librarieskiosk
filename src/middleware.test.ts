import { jwtVerify } from 'jose';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHomeAccessCookieValue } from '@/lib/homeAccess';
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

describe('home access', () => {
    const origin = 'https://kiosk.example';
    const visit = async (path: string, cookies: Record<string, string> = {}) => {
        const request = new NextRequest(origin + path);
        for (const [name, value] of Object.entries(cookies)) request.cookies.set(name, value);
        const response = await middleware(request);
        const location = response.headers.get('location');
        return location ? `to ${location.replace(origin, '')}` : response.status;
    };
    const inAnHour = () => new Date(Date.now() + 3600_000);

    beforeEach(() => {
        vi.stubEnv('KIOSK_ACCESS_TOKEN', token);
        vi.stubEnv('JWT_SECRET', 'test-session-key');
        vi.stubEnv('HOME_ACCESS_ENABLED', 'true');
    });
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('stays closed until it is switched on', async () => {
        const home_access = await createHomeAccessCookieValue(inAnHour());
        vi.stubEnv('HOME_ACCESS_ENABLED', '');
        for (const path of ['/signin', '/api/auth/home', '/chat']) {
            expect(await visit(path, { home_access })).toBe(403);
        }
    });

    it('opens only the sign-in to a stranger', async () => {
        expect(await visit('/signin')).toBe(200);
        expect(await visit('/api/auth/home')).toBe(200);
        for (const path of ['/', '/chat', '/api/chat', '/signin-other']) expect(await visit(path)).toBe(403);
    });

    it('opens patron pages, and nothing else, after a home sign-in', async () => {
        const home_access = await createHomeAccessCookieValue(inAnHour());
        for (const path of ['/dashboard', '/chat', '/api/chat', '/api/media-sessions/abc/url']) {
            expect(await visit(path, { home_access })).toBe(200);
        }
        for (const path of ['/', '/signup', '/forgot-password', '/l/pottsboro_tx', '/admin', '/api/admin/accounts',
            '/api/auth/guest', '/api/auth/login', '/api/auth/signup']) {
            expect(await visit(path, { home_access }), path).toBe(403);
        }
    });

    it('refuses forged and expired home cookies', async () => {
        const expired = await createHomeAccessCookieValue(new Date(Date.now() - 1000));
        for (const home_access of ['true', expired]) expect(await visit('/chat', { home_access })).toBe(403);
    });

    it('sends a returning browser to the home sign-in, but not its API calls', async () => {
        const home_library = 'pottsboro_tx';
        expect(await visit('/', { home_library })).toBe('to /signin');
        expect(await visit('/chat', { home_library })).toBe('to /signin');
        expect(await visit('/api/chat', { home_library })).toBe(403);
        expect(await visit('/admin', { home_library })).toBe(403);
    });

    it('keeps the home sign-in off a kiosk', async () => {
        const unlocked = await middleware(new NextRequest(`${url}?access=${token}`));
        const kiosk_access = unlocked.cookies.get('kiosk_access')!.value;
        expect(await visit('/signin', { kiosk_access })).toBe('to /');
        expect(await visit('/api/auth/home', { kiosk_access })).toBe(403);
    });
});
