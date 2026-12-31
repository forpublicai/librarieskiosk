import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
    findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(),
    poll: vi.fn(), settle: vi.fn(), upload: vi.fn(), enabled: vi.fn(), auth: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ requireActiveSession: mocks.auth, isAuthResult: () => true }));
vi.mock('@/lib/nanogpt', () => ({ pollVideoStatus: mocks.poll, getNanogptKey: () => 'library-key' }));
vi.mock('@/lib/credits', () => ({ settleCreditHold: mocks.settle }));
vi.mock('@/lib/env', () => ({ isR2Enabled: mocks.enabled }));
vi.mock('@/lib/mediaPersistence', () => ({ finalizeVideoUpload: mocks.upload }));
vi.mock('@/lib/db', () => ({ prisma: { mediaSession: mocks } }));

const owner = { userId: 'reader', role: 'PATRON', library: 'Pottsboro, TX', jti: 'visit' };
const pending = { id: 'media', storageStatus: 'PENDING', heldCredits: 15 };
const completed = { status: 'COMPLETED', videoUrl: 'https://provider.test/clip' };
const check = () => GET(new NextRequest('https://kiosk.test/api/video/status?runId=clip'));

beforeEach(() => {
    vi.resetAllMocks();
    mocks.auth.mockResolvedValue({ user: owner });
    mocks.findFirst.mockResolvedValue(pending);
    mocks.poll.mockResolvedValue(completed);
    mocks.settle.mockResolvedValue(true);
});

describe('video status', () => {
    it('requires an owned video before polling, even without R2', async () => {
        mocks.findFirst.mockImplementation(({ where }) => where.userId === 'reader' ? null : pending);
        expect((await check()).status).toBe(404);
        expect(mocks.findFirst.mock.calls[0][0].where).toEqual({
            mode: 'video', userId: 'reader', providerRunId: 'clip',
        });
        expect(mocks.poll).not.toHaveBeenCalled();
    });

    it.each(['FAILED', 'EXPIRED', 'PENDING'])('blocks cleared %s holds before polling', async storageStatus => {
        mocks.findFirst.mockResolvedValue({ ...pending, storageStatus, heldCredits: null });
        expect((await check()).status).toBe(404);
        expect(mocks.poll).not.toHaveBeenCalled();
    });

    it('leaves a completed job on hold until the provider supplies the clip', async () => {
        mocks.poll.mockResolvedValue({ status: 'COMPLETED' });
        expect(await (await check()).json()).toEqual({ status: 'COMPLETED' });
        expect(mocks.settle).not.toHaveBeenCalled();
        expect(mocks.upload).not.toHaveBeenCalled();
    });

    it('never delivers or uploads if a sweep refunded during polling', async () => {
        mocks.enabled.mockReturnValue(true);
        mocks.settle.mockResolvedValue(false);
        mocks.findUnique.mockResolvedValue(null);
        const response = await check();
        expect(response.status).toBe(404);
        expect(await response.json()).not.toHaveProperty('videoUrl');
        expect(mocks.upload).not.toHaveBeenCalled();
    });

    it('settles before saving the provider URL to the original row without R2', async () => {
        const response = await check();
        expect(await response.json()).toEqual({ ...completed, mediaSessionId: pending.id });
        expect(mocks.poll).toHaveBeenCalledWith('clip', 'library-key');
        expect(mocks.settle).toHaveBeenCalledWith(pending.id, 'burn');
        expect(mocks.settle).toHaveBeenCalledBefore(mocks.updateMany);
        expect(mocks.updateMany.mock.calls[0][0]).toEqual({
            where: { id: pending.id, storageStatus: 'PAID' }, data: { sourceProviderUrl: completed.videoUrl, resultUrl: completed.videoUrl },
        });
        expect(mocks.upload).not.toHaveBeenCalled();
    });

    it('allows a paid run to finish uploading after a sweep', async () => {
        mocks.enabled.mockReturnValue(true);
        mocks.findFirst.mockResolvedValue({ ...pending, storageStatus: 'PAID', heldCredits: null });
        mocks.upload.mockResolvedValue({ mediaSessionId: pending.id, signedUrl: 'signed' });
        expect(await (await check()).json()).toMatchObject({ videoUrl: 'signed' });
        expect(mocks.settle).not.toHaveBeenCalled();
    });

    it('limits a shared guest account to its own visit and saves no video URL', async () => {
        mocks.auth.mockResolvedValue({ user: { ...owner, role: 'GUEST' } });
        expect(await (await check()).json()).toEqual({ ...completed, ephemeral: true });
        expect(mocks.findFirst.mock.calls[0][0].where.id).toEqual({ startsWith: 'guest-visit-' });
        expect(mocks.updateMany).not.toHaveBeenCalled();
        expect(mocks.upload).not.toHaveBeenCalled();
    });

    it('refunds a provider failure without returning any video URL', async () => {
        mocks.poll.mockResolvedValue({ ...completed, status: 'FAILED' });
        expect(await (await check()).json()).toEqual({ status: 'FAILED' });
        expect(mocks.settle).toHaveBeenCalledWith(pending.id, 'refund');
    });
});
