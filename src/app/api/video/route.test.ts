import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
    user: { userId: 'guest_1', username: 'guest', role: 'GUEST', library: 'Pottsboro, TX', jti: 'visit_1' },
    rows: [] as { jti: string; slot: number; runId: string | null }[],
    deductCredits: vi.fn(),
    refundCredits: vi.fn(),
    submitVideoGeneration: vi.fn(),
    pollVideoStatus: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
    requireActiveSession: async () => ({ user: mocks.user }),
    isAuthResult: () => true,
}));
vi.mock('@/lib/status', () => ({ requireApproved: async () => null }));
vi.mock('@/lib/env', () => ({ isR2Enabled: () => false }));
vi.mock('@/lib/mediaPersistence', () => ({}));
vi.mock('@/lib/nanogpt', () => ({
    submitVideoGeneration: mocks.submitVideoGeneration,
    pollVideoStatus: mocks.pollVideoStatus,
    getNanogptKey: () => 'key',
}));
vi.mock('@/lib/credits', () => ({
    deductCredits: mocks.deductCredits,
    refundCredits: mocks.refundCredits,
    getGuestLimit: async () => ({ title: 'No guest credits left', message: 'Used up' }),
    logUsage: vi.fn(),
    calculateCredits: () => 15,
    InsufficientCreditsError: class extends Error {},
}));
vi.mock('@/lib/db', () => ({
    prisma: {
        mediaSession: { findFirst: async () => null },
        guestVideo: {
            createMany: async ({ data }: { data: { jti: string; slot: number } }) => {
                if (mocks.rows.some((row) => row.jti === data.jti && row.slot === data.slot)) return { count: 0 };
                mocks.rows.push({ ...data, runId: null });
                return { count: 1 };
            },
            update: async ({ where, data }: { where: { jti_slot: { jti: string } }; data: { runId: string } }) => {
                mocks.rows.find((row) => row.jti === where.jti_slot.jti)!.runId = data.runId;
            },
            deleteMany: async ({ where }: { where: { jti?: string; runId?: string; createdAt?: unknown } }) => {
                if (where.createdAt) return;
                mocks.rows = mocks.rows.filter((row) =>
                    row.jti !== where.jti || (where.runId !== undefined && row.runId !== where.runId));
            },
        },
    },
}));

import { NextRequest } from 'next/server';
import { InsufficientCreditsError } from '@/lib/credits';
import { POST } from './route';
import { GET } from './status/route';

const submit = () => POST(new NextRequest('https://example.test/api/video', {
    method: 'POST',
    body: JSON.stringify({ prompt: 'Blue sky' }),
}));
const poll = (runId: string) => GET(new NextRequest('https://example.test/api/video/status?runId=' + runId));

beforeEach(() => {
    vi.resetAllMocks();
    mocks.rows = [];
    mocks.user.role = 'GUEST';
    mocks.user.jti = 'visit_1';
    mocks.submitVideoGeneration.mockResolvedValue({ runId: 'run_1', status: 'QUEUED' });
    mocks.refundCredits.mockResolvedValue(undefined);
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('videos per guest visit', () => {
    it('refuses a second video without charging, and allows the next visit', async () => {
        expect((await submit()).status).toBe(200);
        const second = await submit();
        expect(second.status).toBe(429);
        expect((await second.json()).guestLimit.title).toBe('Each guest visit includes 1 video');
        expect(mocks.deductCredits).toHaveBeenCalledTimes(1);

        mocks.user.jti = 'visit_2';
        expect((await submit()).status).toBe(200);
    });

    it('lets only one of two simultaneous requests through', async () => {
        const statuses = (await Promise.all([submit(), submit()])).map((response) => response.status);
        expect(statuses.sort()).toEqual([200, 429]);
    });

    it('does not count a video when the provider rejects it or credits run out', async () => {
        mocks.submitVideoGeneration.mockRejectedValueOnce(new Error('Provider down'));
        expect((await submit()).status).toBe(502);
        expect(mocks.refundCredits).toHaveBeenCalledWith('guest_1', 15);

        mocks.deductCredits.mockRejectedValueOnce(new InsufficientCreditsError());
        const broke = await submit();
        expect(broke.status).toBe(402);
        expect((await broke.json()).guestLimit.message).toBe('Used up');

        expect((await submit()).status).toBe(200);
    });

    it('gives a failed clip back once, not again for a later clip', async () => {
        await submit();
        mocks.pollVideoStatus.mockResolvedValue({ status: 'FAILED' });
        await poll('run_1');
        mocks.submitVideoGeneration.mockResolvedValue({ runId: 'run_2', status: 'QUEUED' });
        expect((await submit()).status).toBe(200);
        await poll('run_1');
        expect((await submit()).status).toBe(429);
    });

    it('does not limit people with an account', async () => {
        mocks.user.role = 'PATRON';
        expect((await submit()).status).toBe(200);
        expect((await submit()).status).toBe(200);
        expect(mocks.rows).toEqual([]);
    });
});
