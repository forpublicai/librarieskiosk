import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// A small stand-in database that applies the same filters the route asks for.
// Sessions are really signed and checked.
const db = vi.hoisted(() => {
    process.env.JWT_SECRET = 'unit-test-signing-key';
    return {
        users: [] as { id: string; role: string; status: string; library: string }[],
        resources: {} as Record<string, { notice: string; links: unknown }>,
    };
});
const LIBRARIES = ['Pottsboro, TX', 'Salem City, UT'];

vi.mock('@/lib/db', () => ({
    prisma: {
        activeSession: {
            findUnique: async ({ where }: { where: { userId: string } }) => ({
                library: db.users.find(user => user.id === where.userId)?.library,
                user: db.users.find(user => user.id === where.userId),
            }),
        },
        user: {
            findUnique: async ({ where }: { where: { id: string; role?: { in: string[] }; status?: string } }) =>
                db.users.find((user) => user.id === where.id
                    && (!where.role || where.role.in.includes(user.role))
                    && (!where.status || where.status === user.status)) ?? null,
        },
        library: {
            findMany: async () => LIBRARIES.map((name) => ({ name })),
            findUnique: async ({ where: { name } }: { where: { name: string } }) =>
                LIBRARIES.includes(name) ? { id: name, name, resources: db.resources[name] ?? null } : null,
        },
        libraryResources: {
            upsert: async ({ where, update }: { where: { libraryId: string }; update: { notice: string; links: unknown } }) => {
                db.resources[where.libraryId] = update;
            },
        },
    },
}));

vi.mock('server-only', () => ({}));
import { createKioskAccessCookieValue } from '@/lib/kioskAccess';
import { signToken, type TokenPayload } from '@/lib/auth';
import { GET, PUT } from './route';

const link = { title: 'Classes', description: '', url: 'https://library.example/classes' };
const SALEM = { notice: 'Salem only', links: [link] };

async function headers(userId?: string, claims: Partial<TokenPayload> = {}): Promise<Record<string, string>> {
    if (!userId) return {};
    const token = await signToken({ userId, username: userId, role: 'ADMIN', library: 'Pottsboro, TX', ...claims });
    return { Authorization: `Bearer ${token}` };
}
const put = async (body: unknown, userId?: string, claims?: Partial<TokenPayload>) =>
    PUT(new NextRequest('https://kiosk.test/api/resources', {
        method: 'PUT', headers: await headers(userId, claims), body: JSON.stringify(body),
    }));
const get = async (cookie?: string, auth: Record<string, string> = {}) =>
    (await GET(new NextRequest('https://kiosk.test/api/resources', {
        headers: { ...auth, ...(cookie ? { Cookie: `kiosk_access=${await createKioskAccessCookieValue('', new Date(), cookie)}; kiosk_library=pottsboro_tx` } : {}) },
    }))).json();

beforeEach(() => {
    vi.stubEnv('KIOSK_ACCESS_TOKEN', '');
    db.users = [
        { id: 'admin', role: 'ADMIN', status: 'APPROVED', library: 'Pottsboro, TX' },
        { id: 'patron', role: 'PATRON', status: 'APPROVED', library: 'Pottsboro, TX' },
    ];
    db.resources = { 'Salem City, UT': SALEM };
});

describe('PUT /api/resources', () => {
    it('saves an admin\'s own library and leaves the others alone', async () => {
        const response = await put({ library: 'Pottsboro, TX', notice: ' Hello ', links: [link] }, 'admin');
        expect(response.status).toBe(200);
        expect(db.resources).toEqual({
            'Pottsboro, TX': { notice: 'Hello', links: [link] },
            'Salem City, UT': SALEM,
        });
    });

    const planted = { library: 'Salem City, UT', notice: 'Planted', links: [] };

    it.each([
        ['another library in the request', 'admin', {}],
        ['another library in the token too', 'admin', { library: 'Salem City, UT' }],
        ['a super admin of a different library', 'boss', { role: 'SUPER_ADMIN' }],
    ] as const)('refuses %s', async (_name, userId, claims) => {
        db.users.push({ id: 'boss', role: 'SUPER_ADMIN', status: 'APPROVED', library: 'Pottsboro, TX' });
        expect((await put(planted, userId, claims)).status).toBe(403);
        expect(db.resources).toEqual({ 'Salem City, UT': SALEM });
    });

    it('refuses anyone who is not an approved admin right now', async () => {
        const body = { library: 'Pottsboro, TX', notice: 'Planted', links: [] };
        expect((await put(body)).status).toBe(401);
        expect((await put(body, 'patron', { role: 'PATRON' })).status).toBe(403);
        // Old admin tokens stop working once the account changes.
        expect((await put(body, 'patron')).status).toBe(403);
        db.users[0].status = 'BANNED';
        expect((await put(body, 'admin')).status).toBe(403);
        expect(db.resources).toEqual({ 'Salem City, UT': SALEM });
    });

    it.each(['javascript:alert(1)', 'data:text/html,x'])('refuses the address %s', async (url) => {
        const response = await put({ library: 'Pottsboro, TX', notice: '', links: [{ ...link, url }] }, 'admin');
        expect(response.status).toBe(400);
        expect(db.resources).toEqual({ 'Salem City, UT': SALEM });
    });
});

describe('GET /api/resources', () => {
    const none = { notice: '', links: [] };

    it('shows the kiosk\'s library before sign-in', async () => {
        expect(await get('salem_city_ut')).toEqual({ library: 'Salem City, UT', ...SALEM });
        expect(await get('pottsboro_tx')).toEqual({ library: 'Pottsboro, TX', ...none });
        expect(await get('nowhere')).toEqual({ library: null, ...none });
        expect(await get()).toEqual({ library: null, ...none });
    });

    it('shows a signed-in account its own library, whatever the token or kiosk says', async () => {
        const auth = await headers('patron', { role: 'PATRON', library: 'Salem City, UT' });
        expect((await get('salem_city_ut', auth)).library).toBe('Pottsboro, TX');
    });

    it('falls back to the kiosk\'s library when a session has expired', async () => {
        expect((await get('salem_city_ut', { Authorization: 'Bearer expired' })).library).toBe('Salem City, UT');
    });

    it('never returns an unsafe address, even from the database', async () => {
        db.resources['Salem City, UT'] = { notice: '', links: [{ ...link, url: 'javascript:alert(1)' }, link] };
        expect((await get('salem_city_ut')).links).toEqual([link]);
    });
});
