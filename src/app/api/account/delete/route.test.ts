import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const findMany = vi.hoisted(() => vi.fn());
const deleteObject = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/storage', () => ({ deleteObject }));
vi.mock('@/lib/auth', () => ({
    requireAuth: async () => ({ user: { userId: 'reader' } }),
    isAuthResult: () => true,
    comparePassword: () => true,
}));
vi.mock('@/lib/security', () => ({ verifySecurityAnswer: () => true }));
vi.mock('@/lib/db', () => ({
    prisma: {
        user: { findUnique: async () => ({ id: 'reader', role: 'PATRON', securityAnswerHash: 'saved' }), delete: vi.fn() },
        mediaSession: { findMany, deleteMany: vi.fn() },
        usageLog: { deleteMany: vi.fn() },
        conversation: { deleteMany: vi.fn() },
        creditRequest: { deleteMany: vi.fn() },
        $transaction: vi.fn(),
    },
}));

import { DELETE } from './route';

it('collects every account key without a status filter and deletes shared keys once', async () => {
    findMany.mockResolvedValue([
        { objectKey: 'image', thumbnailKey: 'thumb' },
        { objectKey: 'image', thumbnailKey: null },
        { objectKey: null, thumbnailKey: 'partial' },
    ]);
    const response = await DELETE(new NextRequest('https://kiosk.test/api/account/delete', {
        method: 'DELETE', body: JSON.stringify({ password: 'test', answer: 'test', confirmation: 'delete my account' }),
    }));
    expect(response.status).toBe(200);
    expect(findMany.mock.calls[0][0].where).toEqual({ userId: 'reader' });
    expect(deleteObject.mock.calls).toEqual([['image'], ['thumb'], ['partial']]);
});
