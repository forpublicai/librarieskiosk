import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { DUMMY_BCRYPT_HASH } from '@/lib/security';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/rateLimit', () => ({ limitAuth: async () => null, clearAuthLimits: vi.fn() }));
const comparePassword = vi.hoisted(() => vi.fn(() => false));
const findUnique = vi.hoisted(() => vi.fn());
const signToken = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth', () => ({ comparePassword, signToken }));
vi.mock('@/lib/db', () => ({ prisma: { user: { findUnique } } }));

import { POST } from './route';

it('runs bcrypt once with the appropriate hash for either failed login', async () => {
    findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ passwordHash: 'stored' });
    for (const username of ['unknown', 'known']) {
        const response = await POST(new NextRequest('https://kiosk.test/api/auth/login', {
            method: 'POST', body: JSON.stringify({ username, password: 'wrong' }),
        }));
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: 'Invalid username or password' });
    }
    expect(comparePassword.mock.calls).toEqual([['wrong', DUMMY_BCRYPT_HASH], ['wrong', 'stored']]);
});

it.each(['guest', 'guest_pottsboro_tx', 'other_guest', 'missing'])(
    'uses the dummy comparison and rejects password login for %s', async username => {
        findUnique.mockResolvedValueOnce(username === 'missing' ? null : { role: 'GUEST', passwordHash: 'stored' });
        // Even a matching comparison must never grant a guest session.
        comparePassword.mockReset().mockReturnValueOnce(true);
        const response = await POST(new NextRequest('https://kiosk.test/api/auth/login', {
            method: 'POST', body: JSON.stringify({ username, password: 'candidate' }),
        }));
        expect(comparePassword).toHaveBeenCalledExactlyOnceWith('candidate', DUMMY_BCRYPT_HASH);
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: 'Invalid username or password' });
        expect(signToken).not.toHaveBeenCalled();
    }
);
