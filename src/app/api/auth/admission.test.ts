import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { requireActiveSession } from '@/lib/auth';
import { createKioskAccessCookieValue } from '@/lib/kioskAccess';
import { POST as signup } from './signup/route';
import { POST as login } from './login/route';
import { POST as heartbeat } from './heartbeat/route';
import { POST as guest } from './guest/route';

const { db, tx } = vi.hoisted(() => {
    process.env.JWT_SECRET = 'unit-test-signing-key';
    process.env.KIOSK_ACCESS_TOKEN = 'device';
    const tx = {
        $queryRaw: vi.fn(),
        activeSession: { deleteMany: vi.fn(), count: vi.fn() },
        user: { update: vi.fn() },
    };
    const db = {
        $transaction: vi.fn(async (callback) => callback(tx)),
        library: { findMany: vi.fn() },
        user: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
        activeSession: { findUnique: vi.fn(), updateMany: vi.fn() },
    };
    return { db, tx };
});
vi.mock('server-only', () => ({}));
vi.mock('@/lib/rateLimit', () => ({ limitAuth: async () => null, clearAuthLimits: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('@/lib/credits', () => ({ renewalIso: vi.fn(), resetCreditsIfNeeded: vi.fn() }));
vi.mock('bcryptjs', () => ({ compareSync: () => true, hashSync: () => 'hash' }));

const library = 'Pottsboro, TX';
const pending = { id: 'reader', username: 'reader', library, role: 'PATRON', status: 'PENDING' };
const form = {
    username: 'reader', password: 'reader123', library,
    securityQuestion: 'What was the name of your first pet?', securityAnswer: 'sunshine',
};
function request(body: object = form, token?: string) {
    return new NextRequest('https://example.test/', {
        method: 'POST', body: JSON.stringify(body),
        headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    db.library.findMany.mockResolvedValue([{ name: library }, { name: 'Salem City, UT' }]);
});

it('uses the signed library for signup and rejects another library before writing', async () => {
    const req = request({ ...form, library: 'Salem City, UT' });
    req.cookies.set('kiosk_access', await createKioskAccessCookieValue('device', new Date(), 'pottsboro_tx'));
    req.cookies.set('kiosk_library', 'salem_city_ut');
    expect((await signup(req)).status).toBe(403);
    expect(db.user.create).not.toHaveBeenCalled();
});

it.each([
    ['pottsboro_tx', 'guest_pottsboro_tx', 17],
    [undefined, 'guest', 42],
] as const)('routes guest credits with signed scope %s despite an unsigned cookie', async (slug, username, credits) => {
    const req = request();
    req.cookies.set('kiosk_access', await createKioskAccessCookieValue('device', new Date(), slug));
    req.cookies.set('kiosk_library', 'salem_city_ut');
    db.user.findUnique.mockResolvedValue({ id: username, role: 'GUEST', status: 'APPROVED', library });
    db.user.update.mockResolvedValue({ id: username, username, role: 'GUEST', credits });
    const response = await guest(req);
    expect(db.user.findUnique).toHaveBeenCalledExactlyOnceWith({ where: { username } });
    expect((await response.json()).user).toMatchObject({ username, credits });
});

it('keeps pending signup, login, heartbeat and generation seatless', async () => {
    const req = request();
    req.cookies.set('kiosk_access', await createKioskAccessCookieValue('device', new Date(), 'pottsboro_tx'));
    db.user.findUnique.mockResolvedValueOnce(null).mockResolvedValue(pending);
    db.user.create.mockResolvedValue(pending);
    db.user.update.mockResolvedValue(pending);
    db.activeSession.findUnique.mockResolvedValue({ user: pending, library: '' });
    db.activeSession.updateMany.mockResolvedValue({ count: 0 });
    const created = await signup(req);
    expect(created.status).toBe(201);
    const { token } = await created.json();
    expect((await heartbeat(request({}, token))).status).toBe(204);
    expect(await requireActiveSession(request({}, token))).toMatchObject({ status: 403 });
    expect(db.activeSession.updateMany).toHaveBeenCalledTimes(2);
    for (const [{ where }] of db.activeSession.updateMany.mock.calls) {
        expect(where).toMatchObject({ userId: pending.id, user: { status: 'APPROVED' } });
    }
    const signedIn = await login(request());
    expect(signedIn.status).toBe(200);
    expect((await signedIn.json()).user.status).toBe('PENDING');
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(tx.user.update).not.toHaveBeenCalled();
});

it.each([[0, 200], [1, 409]])('locks the library before cleanup and counting with %i seats taken', async (count, status) => {
    const approved = { ...pending, status: 'APPROVED' };
    db.user.findUnique.mockResolvedValue(approved);
    tx.user.update.mockResolvedValue(approved);
    tx.$queryRaw.mockResolvedValue([{ name: library, maxConcurrentSessions: 1 }]);
    tx.activeSession.count.mockResolvedValue(count);
    expect((await login(request())).status).toBe(status);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    const [[sql, name]] = tx.$queryRaw.mock.calls;
    expect(sql.join('$1').replace(/\s+/g, ' ').trim()).toBe(
        'SELECT "name", "maxConcurrentSessions" FROM "Library" WHERE "name" = $1 FOR UPDATE'
    );
    expect(name).toBe(library);
    expect(tx.$queryRaw).toHaveBeenCalledBefore(tx.activeSession.deleteMany);
    expect(tx.activeSession.deleteMany).toHaveBeenCalledBefore(tx.activeSession.count);
    expect(tx.user.update).toHaveBeenCalledTimes(count ? 0 : 1);
    if (!count) {
        expect(tx.activeSession.count).toHaveBeenCalledBefore(tx.user.update);
        expect(tx.user.update.mock.calls[0][0].data.sessions.create).toEqual({ jti: expect.any(String), library });
    }
});
