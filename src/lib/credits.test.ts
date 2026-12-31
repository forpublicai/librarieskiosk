import { NextRequest } from 'next/server';
import { GET as openClip } from '@/app/api/media-sessions/[id]/url/route';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('./auth', () => ({
    requirePersonalAuth: () => ({ user: { userId: 'reader' } }),
    isAuthResult: () => true,
}));
vi.mock('./mediaPersistence', () => ({ finalizeVideoUpload: mocks.upload }));
vi.mock('./env', () => ({ isR2Enabled: mocks.enabled }));
vi.mock('./nanogpt', () => ({ getNanogptKey: vi.fn(), pollVideoStatus: vi.fn() }));
import { getNanogptKey, pollVideoStatus } from './nanogpt';

const mocks = vi.hoisted(() => {
    const tx = {
        $queryRawUnsafe: vi.fn(),
        $executeRawUnsafe: vi.fn(),
    };
    return {
        tx,
        upload: vi.fn(),
        enabled: vi.fn(),
        prisma: {
            $transaction: vi.fn(async (callback: (txArg: typeof tx) => unknown) => callback(tx)),
            $executeRawUnsafe: vi.fn(),
            usageLog: { create: vi.fn() },
            mediaSession: {
                findMany: vi.fn(),
                findUnique: vi.fn(),
            },
        },
    };
});

vi.mock('@/lib/db', () => ({
    prisma: mocks.prisma,
}));

// Fix the renewal window so test SQL assertions are stable.
const FIXED_NOW = new Date('2026-05-20T12:00:00.000Z');
vi.mock('./creditRenewalWindow', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./creditRenewalWindow')>();
    return {
        ...actual,
        getFixedWeeklyRenewalWindow: vi.fn(() =>
            actual.getFixedWeeklyRenewalWindow(FIXED_NOW)
        ),
    };
});

import { logUsage, refundCredits, settleCreditHold, sweepStaleCreditHolds } from './credits';

beforeEach(() => {
    vi.clearAllMocks();
});

describe('logUsage', () => {
    it.each(['cme42j38z0001', 'guest'])('counts guest usage without prompts for %s', async userId => {
        await logUsage({ userId, role: 'GUEST' }, 'video', 'model', 'private text', 25);
        expect(mocks.prisma.usageLog.create).toHaveBeenCalledWith({
            data: { userId, mode: 'video', model: 'model', prompt: '', creditsUsed: 25 },
        });
    });

    it('retains the first 500 characters for a personal account', async () => {
        await logUsage({ userId: 'cme42j38z0001', role: 'PATRON' }, 'chat', 'model', 'x'.repeat(501), 0);
        expect(mocks.prisma.usageLog.create).toHaveBeenCalledWith({
            data: { userId: 'cme42j38z0001', mode: 'chat', model: 'model', prompt: 'x'.repeat(500), creditsUsed: 0 },
        });
    });
});

describe('refundCredits', () => {
    it('no-ops on non-positive amounts', async () => {
        await refundCredits('user_1', 0);
        await refundCredits('user_1', -5);
        expect(mocks.prisma.$executeRawUnsafe).not.toHaveBeenCalled();
    });

    it('increments the user balance with a reset-race-safe CASE', async () => {
        mocks.prisma.$executeRawUnsafe.mockResolvedValue(1);

        await refundCredits('user_1', 25);

        expect(mocks.prisma.$executeRawUnsafe).toHaveBeenCalledTimes(1);
        const [sql, userId, , amount] = mocks.prisma.$executeRawUnsafe.mock.calls[0];
        expect(userId).toBe('user_1');
        expect(amount).toBe(25);
        // Reset-race CASE must be present so a refund landing after the
        // weekly boundary resets-and-adds rather than being silently wiped.
        expect(sql).toMatch(/"creditsResetAt" < \$2/);
        expect(sql).toMatch(/\+ \$3/);
    });
});

describe('settleCreditHold', () => {
    it('removes only the claimed guest hold and still refunds it', async () => {
        mocks.tx.$queryRawUnsafe.mockResolvedValueOnce([{ userId: 'guest', heldCredits: 10, guest: true }]);
        await settleCreditHold('hold', 'refund');
        expect(mocks.tx.$executeRawUnsafe.mock.calls[0]).toEqual(['DELETE FROM "MediaSession" WHERE "id" = $1', 'hold']);
        expect(mocks.tx.$executeRawUnsafe.mock.calls[1]).toEqual([
            expect.stringContaining('UPDATE "User"'), 'guest', expect.any(Date), 10,
        ]);
    });

    it('burn: claims the hold and clears heldCredits without touching User.credits', async () => {
        mocks.tx.$queryRawUnsafe.mockResolvedValueOnce([
            { heldCredits: 25, userId: 'user_1' },
        ]);
        mocks.tx.$executeRawUnsafe.mockResolvedValueOnce(1);

        const claimed = await settleCreditHold('ms_1', 'burn');

        expect(claimed).toBe(true);
        // Burn does exactly one UPDATE (clear hold). Refund would do two.
        expect(mocks.tx.$executeRawUnsafe).toHaveBeenCalledTimes(1);
        const [clearSql] = mocks.tx.$executeRawUnsafe.mock.calls[0];
        expect(clearSql).toMatch(/UPDATE "MediaSession" SET "heldCredits" = NULL/);
    });

    it('refund: claims the hold, clears it, and credits User.credits back by the held amount', async () => {
        mocks.tx.$queryRawUnsafe.mockResolvedValueOnce([
            { heldCredits: 25, userId: 'user_1' },
        ]);
        mocks.tx.$executeRawUnsafe.mockResolvedValue(1);

        const claimed = await settleCreditHold('ms_1', 'refund');

        expect(claimed).toBe(true);
        // 1: clear hold, 2: increment user balance.
        expect(mocks.tx.$executeRawUnsafe).toHaveBeenCalledTimes(2);
        const [clearSql] = mocks.tx.$executeRawUnsafe.mock.calls[0];
        expect(clearSql).toContain(`"storageStatus" = 'FAILED'`);
        for (const field of ['resultUrl', 'sourceProviderUrl', 'objectKey', 'thumbnailKey']) {
            expect(clearSql).toContain(`"${field}" = NULL`);
        }
        const [refundSql, userId, , amount] = mocks.tx.$executeRawUnsafe.mock.calls[1];
        expect(userId).toBe('user_1');
        expect(amount).toBe(25);
        // Same reset-race CASE as refundCredits.
        expect(refundSql).toMatch(/"creditsResetAt" < \$2/);
        expect(refundSql).toMatch(/\+ \$3/);
    });

    it('is idempotent: returns false and does not touch User.credits when the row has no outstanding hold', async () => {
        mocks.tx.$queryRawUnsafe.mockResolvedValueOnce([]);

        const claimed = await settleCreditHold('ms_1', 'refund');

        expect(claimed).toBe(false);
        expect(mocks.tx.$executeRawUnsafe).not.toHaveBeenCalled();
    });

    it('refund: does not touch User.credits when the claimed amount is zero', async () => {
        mocks.tx.$queryRawUnsafe.mockResolvedValueOnce([
            { heldCredits: 0, userId: 'user_1' },
        ]);
        mocks.tx.$executeRawUnsafe.mockResolvedValue(1);

        const claimed = await settleCreditHold('ms_1', 'refund');

        expect(claimed).toBe(true);
        // Only the clear UPDATE runs; no refund increment for a zero hold.
        expect(mocks.tx.$executeRawUnsafe).toHaveBeenCalledTimes(1);
    });

    it('uses SELECT ... FOR UPDATE as the atomic claim primitive', async () => {
        mocks.tx.$queryRawUnsafe.mockResolvedValueOnce([
            { heldCredits: 5, userId: 'user_1' },
        ]);
        mocks.tx.$executeRawUnsafe.mockResolvedValue(1);

        await settleCreditHold('ms_1', 'burn');

        const [sql, mediaSessionId] = mocks.tx.$queryRawUnsafe.mock.calls[0];
        expect(mediaSessionId).toBe('ms_1');
        expect(sql).toMatch(/SELECT "heldCredits", "userId"/);
        expect(sql).toMatch(/FROM "MediaSession"/);
        expect(sql).toMatch(/"heldCredits" IS NOT NULL/);
        expect(sql).toMatch(/FOR UPDATE/);
    });
});

describe('sweepStaleCreditHolds', () => {
    const row = (id: string, ageMinutes = 45) => ({
        id, userId: 'reader', providerRunId: `run_${id}`, user: { library: 'Pottsboro, TX', role: 'PATRON' },
        createdAt: new Date(Date.now() - ageMinutes * 60_000),
    });

    const videoUrl = 'https://provider.test/finished.mp4';

    it.each([false, true])('charges a completed video beyond the cutoff and opens it from history (storage %s)', async enabled => {
        const clip = { ...row('done', 300), storageStatus: 'PENDING', resultUrl: null };
        mocks.enabled.mockReturnValue(enabled);
        mocks.prisma.mediaSession.findMany.mockResolvedValueOnce([clip]);
        mocks.prisma.mediaSession.findUnique.mockResolvedValueOnce(clip);
        vi.mocked(getNanogptKey).mockReturnValue('branch-key');
        vi.mocked(pollVideoStatus).mockResolvedValueOnce({ status: 'COMPLETED', videoUrl });
        mocks.tx.$queryRawUnsafe.mockResolvedValueOnce([{ heldCredits: 15, userId: 'reader' }]);
        mocks.tx.$executeRawUnsafe.mockImplementationOnce((sql, id, url) => {
            expect(id).toBe(clip.id);
            expect(sql).toContain('"resultUrl" = COALESCE($2, "resultUrl")');
            expect(sql).toContain('"sourceProviderUrl" = COALESCE($2, "sourceProviderUrl")');
            Object.assign(clip, { resultUrl: url, storageStatus: 'PAID' });
            return 1;
        });

        expect(await sweepStaleCreditHolds(30)).toBe(0);
        expect(getNanogptKey).toHaveBeenCalledWith('Pottsboro, TX');
        expect(pollVideoStatus).toHaveBeenCalledWith('run_done', 'branch-key');
        expect(mocks.tx.$executeRawUnsafe).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("'PAID'"), 'done', videoUrl);
        if (enabled) {
            expect(mocks.upload).toHaveBeenCalledExactlyOnceWith({
                userId: 'reader', mediaSessionId: 'done', providerVideoUrl: videoUrl, apiKey: 'branch-key',
            });
            expect(mocks.tx.$executeRawUnsafe).toHaveBeenCalledBefore(mocks.upload);
        } else {
            expect(mocks.upload).not.toHaveBeenCalled();
        }

        const response = await openClip(new NextRequest('https://kiosk.test/api/media-sessions/done/url'), {
            params: Promise.resolve({ id: clip.id }),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ url: videoUrl });
    });

    it('waits for the completed clip link before charging', async () => {
        mocks.prisma.mediaSession.findMany.mockResolvedValueOnce([row('waiting')]);
        vi.mocked(pollVideoStatus).mockResolvedValueOnce({ status: 'COMPLETED' });
        expect(await sweepStaleCreditHolds(30)).toBe(0);
        expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
        expect(mocks.upload).not.toHaveBeenCalled();
    });

    it('neither stores guest links nor uploads after losing a settlement race', async () => {
        const guest = row('guest');
        guest.user.role = 'GUEST';
        mocks.enabled.mockReturnValue(true);
        mocks.prisma.mediaSession.findMany.mockResolvedValueOnce([guest, row('lost')]);
        vi.mocked(pollVideoStatus).mockResolvedValue({ status: 'COMPLETED', videoUrl });
        mocks.tx.$queryRawUnsafe.mockResolvedValueOnce([{ heldCredits: 15, userId: 'guest', guest: true }]).mockResolvedValueOnce([]);
        expect(await sweepStaleCreditHolds(30)).toBe(0);
        expect(mocks.tx.$executeRawUnsafe).toHaveBeenCalledExactlyOnceWith('DELETE FROM "MediaSession" WHERE "id" = $1', 'guest');
        expect(mocks.upload).not.toHaveBeenCalled();
    });

    it('retains pending and unreachable jobs until four hours, then refunds each once', async () => {
        mocks.prisma.mediaSession.findMany.mockResolvedValueOnce([
            row('waiting'), row('offline'), row('timeout', 241), row('outage', 241),
        ]);
        vi.mocked(pollVideoStatus)
            .mockResolvedValueOnce({ status: 'PENDING' })
            .mockRejectedValueOnce(new Error('network error'))
            .mockResolvedValueOnce({ status: 'RUNNING' })
            .mockRejectedValueOnce(new Error('network error'));
        mocks.tx.$queryRawUnsafe.mockResolvedValue([{ heldCredits: 15, userId: 'reader' }]);

        expect(await sweepStaleCreditHolds(30)).toBe(2);
        expect(pollVideoStatus).toHaveBeenCalledTimes(4);
        expect(mocks.tx.$queryRawUnsafe.mock.calls.map(call => call[1])).toEqual(['timeout', 'outage']);
    });

    it('refunds failed and canceled rows and counts only claims that won', async () => {
        mocks.prisma.mediaSession.findMany.mockResolvedValueOnce([row('ms_a'), row('ms_b'), row('ms_c')]);
        vi.mocked(pollVideoStatus)
            .mockResolvedValueOnce({ status: 'FAILED' })
            .mockResolvedValueOnce({ status: 'CANCELED' })
            .mockResolvedValueOnce({ status: 'FAILED' });
        // First two claim successfully; third was settled by a concurrent poller.
        mocks.tx.$queryRawUnsafe
            .mockResolvedValueOnce([{ heldCredits: 10, userId: 'user_1' }])
            .mockResolvedValueOnce([{ heldCredits: 5, userId: 'user_2' }])
            .mockResolvedValueOnce([]);
        mocks.tx.$executeRawUnsafe.mockResolvedValue(1);

        const refunded = await sweepStaleCreditHolds(30);

        expect(refunded).toBe(2);
        expect(mocks.prisma.mediaSession.findMany).toHaveBeenCalledTimes(1);
        const findArgs = mocks.prisma.mediaSession.findMany.mock.calls[0][0];
        expect(findArgs.where.heldCredits).toEqual({ not: null });
        expect(findArgs.where.createdAt.lt).toBeInstanceOf(Date);
        // ~30 minutes before now, give or take execution time.
        const cutoffMs = (findArgs.where.createdAt.lt as Date).getTime();
        const expectedMs = Date.now() - 30 * 60 * 1000;
        expect(Math.abs(cutoffMs - expectedMs)).toBeLessThan(2000);
    });

    it('returns 0 when nothing is stale', async () => {
        mocks.prisma.mediaSession.findMany.mockResolvedValueOnce([]);

        await expect(sweepStaleCreditHolds(30)).resolves.toBe(0);
        expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    });
});
