import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword, requireAuth, SESSION_IDLE_MS, signToken, verifyToken } from '@/lib/auth';
import { GET as usage } from '@/app/api/account/usage/route';
import { GET as conversations } from '@/app/api/conversations/route';
import { GET as media } from '@/app/api/media-sessions/route';
import { GET as requests } from '@/app/api/credit-requests/route';
import { GET as accounts, PATCH as changeStatus } from '@/app/api/admin/accounts/route';
import { POST as login } from './login/route';
import { POST as signup } from './signup/route';
import { POST as guest } from './guest/route';
import { POST as logout } from './logout/route';
import { POST as cleanup } from './cleanup/route';
import { POST as heartbeat } from './heartbeat/route';
import { POST as changePassword } from './change-password/route';
import { POST as resetPassword } from './forgot-password/reset/route';

vi.mock('server-only', () => ({}));
const db = vi.hoisted(() => {
    process.env.JWT_SECRET = 'unit-test-signing-key';
    return {
        $transaction: vi.fn(),
        mediaSession: { deleteMany: vi.fn() },
        activeSession: { findUnique: vi.fn(), deleteMany: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
        user: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
        library: { findUnique: vi.fn() },
    };
});
vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('@/lib/rateLimit', () => ({ limitAuth: async () => null, clearAuthLimits: vi.fn() }));
vi.mock('@/lib/credits', () => ({
    renewalIso: vi.fn(), resetCreditsIfNeeded: vi.fn(), resetLibraryPoolIfNeeded: vi.fn(),
}));

const password = 'local-test';
const account = {
    id: 'reader', username: 'reader', library: 'Pottsboro, TX', role: 'PATRON', status: 'APPROVED',
    passwordHash: hashPassword(password), securityAnswerHash: hashPassword('answer'),
};
const claims = { userId: account.id, username: account.username, library: 'Old library', jti: 'visit' };

function request(token: string, body?: object) {
    return new NextRequest('https://kiosk.test/api', {
        headers: { Authorization: `Bearer ${token}` },
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
    });
}

beforeEach(() => {
    vi.resetAllMocks();
    db.user.findUnique.mockResolvedValue(account);
    db.user.update.mockResolvedValue(account);
    db.activeSession.findUnique.mockResolvedValue({ user: account, library: account.library });
});

describe('live authorization', () => {
    it.each(['PATRON', 'ADMIN'] as const)('rejects a revoked %s token across protected routes', async role => {
        const token = await signToken({ ...claims, role });
        await logout(request(token));
        expect(db.activeSession.deleteMany).toHaveBeenCalledWith({ where: { jti: claims.jti } });
        db.activeSession.findUnique.mockResolvedValue(null);
        for (const handler of [usage, conversations, media, requests, accounts, heartbeat]) {
            expect((await handler(request(token))).status).toBe(401);
        }
    });

    it.each([1, 0])('cleans up only settled guest holds even if logout runs first (%i active)', async count => {
        const token = await signToken({ ...claims, role: 'GUEST' });
        const revoke = Promise.resolve({ count });
        const remove = Promise.resolve({ count: 1 });
        db.activeSession.deleteMany.mockReturnValue(revoke);
        db.mediaSession.deleteMany.mockReturnValue(remove);
        db.$transaction.mockImplementation(operations => Promise.all(operations));

        expect((await logout(request(token))).status).toBe(200);
        expect(db.activeSession.deleteMany).toHaveBeenCalledWith({ where: { jti: 'visit' } });
        expect(db.mediaSession.deleteMany).toHaveBeenCalledWith({
            where: { userId: account.id, id: { startsWith: 'guest-visit-' }, heldCredits: null },
        });
        expect(db.$transaction).toHaveBeenCalledWith([revoke, remove]);

        db.activeSession.findUnique.mockResolvedValue(null);
        const late = await cleanup(request('', { token }));
        expect(late.status).toBe(200);
        expect(await late.json()).toEqual({ cleaned: 0 });
        expect(db.mediaSession.deleteMany).toHaveBeenCalledTimes(1);
    });

    it('uses current privileges and checks both the session owner and idle boundary', async () => {
        const token = await signToken({ ...claims, role: 'ADMIN' });
        const before = Date.now();
        expect(await requireAuth(request(token))).toMatchObject({
            user: { library: account.library, role: 'PATRON', status: 'APPROVED' },
        });
        const { where } = db.activeSession.findUnique.mock.calls[0][0];
        expect(where).toMatchObject({ jti: 'visit', userId: account.id });
        expect(where.lastActivity.gt.getTime()).toBeGreaterThanOrEqual(before - SESSION_IDLE_MS);
        expect(where.lastActivity.gt.getTime()).toBeLessThanOrEqual(Date.now() - SESSION_IDLE_MS);
        expect((await accounts(request(token))).status).toBe(403);
        db.activeSession.findUnique.mockResolvedValue({ user: { ...account, role: 'ADMIN', status: 'BANNED' } });
        expect((await accounts(request(token))).status).toBe(403);
        expect((await usage(request(token))).status).toBe(403);
    });

    it.each(['BANNED', 'PENDING'])('revokes all sessions with the status change to %s', async status => {
        db.activeSession.findUnique.mockResolvedValue({ user: { ...account, role: 'ADMIN' } });
        const token = await signToken({ ...claims, role: 'ADMIN' });
        expect((await changeStatus(request(token, { userId: account.id, status }))).status).toBe(200);
        expect(db.user.update.mock.calls[0][0].data).toEqual({ status, sessions: { deleteMany: {} } });
    });

    it.each([changePassword, resetPassword])('revokes every session in the password write (%#)', async handler => {
        const token = await signToken({ ...claims, role: 'PATRON' });
        const response = await handler(request(token, {
            username: account.username, answer: 'answer', currentPassword: password, newPassword: 'updated',
        }));
        expect(response.status).toBe(200);
        expect(db.user.update.mock.calls[0][0].data).toEqual({
            passwordHash: expect.any(String), sessions: { deleteMany: {} },
        });
    });
});

describe('session admission', () => {
    it.each(['ADMIN', 'SUPER_ADMIN', 'GUEST'] as const)('creates and refreshes a %s session', async role => {
        const user = { ...account, role };
        db.user.findUnique.mockResolvedValue(user);
        db.user.update.mockResolvedValue(user);
        const handler = role === 'GUEST' ? guest : login;
        const response = await handler(request('', { username: user.username, password }));
        expect(response.status).toBe(200);
        const { token } = await response.json();
        const { jti } = await verifyToken(token);
        expect(db.user.update.mock.calls[0][0].data.sessions.create).toEqual({ jti, library: '' });
        expect(db.activeSession.count).not.toHaveBeenCalled();
        db.activeSession.findUnique.mockResolvedValue({ user });
        db.activeSession.updateMany.mockResolvedValue({ count: 1 });
        expect((await heartbeat(request(token))).status).toBe(204);
        expect(db.activeSession.updateMany.mock.calls[0][0].where.jti).toBe(jti);
    });

    it.each(['login', 'signup'])('reserves a seat only for approved patrons on %s', async action => {
        db.library.findUnique.mockResolvedValue({ maxConcurrentSessions: 1 });
        db.activeSession.count.mockImplementation(({ where }) =>
            ['ADMIN', 'SUPER_ADMIN', 'GUEST'].filter(role => !where.user || where.user.role === role).length);
        if (action === 'signup') {
            db.user.findUnique.mockResolvedValue(null);
            db.user.create.mockResolvedValue({ ...account, status: 'PENDING' });
        } else {
            const tx = {
                $queryRaw: async () => [{ name: account.library, maxConcurrentSessions: 1 }],
                activeSession: db.activeSession, user: db.user,
            };
            db.$transaction.mockImplementation(callback => callback(tx));
        }
        const handler = action === 'signup' ? signup : login;
        const response = await handler(request('', {
            username: account.username, password, library: account.library,
            securityQuestion: 'What was the name of your first pet?', securityAnswer: 'answer',
        }));
        expect(response.status).toBe(action === 'signup' ? 201 : 200);
        const { token } = await response.json();
        const { jti } = await verifyToken(token);
        if (action === 'signup') {
            expect(db.activeSession.count).not.toHaveBeenCalled();
            expect(db.user.create.mock.calls[0][0].data.sessions.create).toEqual({ jti, library: '' });
            db.activeSession.findUnique.mockResolvedValue({ user: account, library: '' });
            expect(await requireAuth(request(token))).toMatchObject({ status: 401 });
        } else {
            expect(db.activeSession.count.mock.calls[0][0].where).toMatchObject({
                library: account.library, user: { role: 'PATRON', status: 'APPROVED' },
            });
            expect(db.user.update.mock.calls[0][0].data.sessions.create).toEqual({ jti, library: account.library });
        }
    });
});
