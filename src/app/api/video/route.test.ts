import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
    user: { userId: 'guest_1', username: 'guest', role: 'GUEST', library: 'Pottsboro, TX' },
    deductCredits: vi.fn(),
    refundCredits: vi.fn(),
    submitVideoGeneration: vi.fn(),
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

import { NextRequest } from 'next/server';
import { InsufficientCreditsError } from '@/lib/credits';
import { POST } from './route';

const submit = () => POST(new NextRequest('https://example.test/api/video', {
    method: 'POST',
    body: JSON.stringify({ prompt: 'Blue sky' }),
}));

beforeEach(() => {
    vi.resetAllMocks();
    mocks.user.role = 'GUEST';
    mocks.submitVideoGeneration.mockResolvedValue({ runId: 'run_1', status: 'QUEUED' });
    mocks.refundCredits.mockResolvedValue(undefined);
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('POST /api/video', () => {
    it('lets a guest make more than one video in a visit, charging for each', async () => {
        expect((await submit()).status).toBe(200);
        expect((await submit()).status).toBe(200);
        expect(mocks.deductCredits.mock.calls).toEqual([['guest_1', 15], ['guest_1', 15]]);
    });

    it('refunds a video that the provider rejects', async () => {
        mocks.submitVideoGeneration.mockRejectedValueOnce(new Error('Provider down'));
        expect((await submit()).status).toBe(502);
        expect(mocks.refundCredits).toHaveBeenCalledWith('guest_1', 15);
        expect((await submit()).status).toBe(200);
    });

    it('tells a guest when credits run out, without calling the provider', async () => {
        mocks.deductCredits.mockRejectedValueOnce(new InsufficientCreditsError());
        const broke = await submit();
        expect(broke.status).toBe(402);
        expect((await broke.json()).guestLimit.message).toBe('Used up');
        expect(mocks.submitVideoGeneration).not.toHaveBeenCalled();
    });

    it('lets people with an account make more than one video', async () => {
        mocks.user.role = 'PATRON';
        expect((await submit()).status).toBe(200);
        expect((await submit()).status).toBe(200);
    });
});
