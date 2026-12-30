import { expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { requirePersonalAuth, signToken } from '@/lib/auth';
import * as usage from './account/usage/route';
import * as requests from './credit-requests/route';
import * as media from './media-sessions/route';
import * as item from './media-sessions/[id]/route';
import * as url from './media-sessions/[id]/url/route';
import * as download from './media-sessions/[id]/download/route';
import * as conversation from './conversations/[id]/route';

vi.mock('server-only', () => ({}));
const findUnique = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ prisma: { activeSession: { findUnique } } }));
vi.hoisted(() => vi.stubEnv('JWT_SECRET', 'local-test-signing-key'));

const account = { userId: 'cme42j38z0001', username: 'visitor', library: 'Test' };

async function request(role: 'GUEST' | 'PATRON', method = 'GET') {
    findUnique.mockResolvedValue({
        library: role === 'PATRON' ? account.library : '',
        user: { ...account, role, status: 'APPROVED' },
    });
    const token = await signToken({ ...account, role });
    return new NextRequest('https://example.test/api/', {
        method, headers: { Authorization: `Bearer ${token}` },
    });
}

it.each([
    ['GET usage', usage.GET],
    ['GET credit requests', requests.GET],
    ['POST credit requests', requests.POST],
    ['GET media', media.GET],
    ['POST media', media.POST],
    ['GET media item', item.GET],
    ['DELETE media item', item.DELETE],
    ['GET media URL', url.GET],
    ['GET media download', download.GET],
    ['GET conversation', conversation.GET],
    ['DELETE conversation', conversation.DELETE],
] as const)('refuses a guest before reading personal data: %s', async (label, handler) => {
    const response = await handler(await request('GUEST', label.split(' ')[0]), {
        params: Promise.resolve({ id: 'example' }),
    });
    expect(response.status).toBe(403);
});

it('preserves patron access and rejects missing credentials', async () => {
    expect(await requirePersonalAuth(await request('PATRON'))).toMatchObject({ user: account });
    expect((await usage.GET(new NextRequest('https://example.test/api/account/usage'))).status).toBe(401);
});
