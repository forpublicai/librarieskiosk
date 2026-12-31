import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const mediaSession = vi.hoisted(() => ({
    findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), deleteMany: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ prisma: { mediaSession } }));
vi.mock('@/lib/auth', () => ({
    requirePersonalAuth: async () => ({ user: { userId: 'reader', library: 'Public AI', role: 'PATRON' } }),
    isAuthResult: (result: object) => 'user' in result,
    requireSession: async () => ({ status: 401 }),
}));
const download = vi.hoisted(() => vi.fn());
vi.mock('@/lib/storage', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/storage')>(), fetchBytesFromUrl: download,
}));

import { POST } from './route';
import { GET } from './[id]/download/route';
import { POST as cleanup } from '../auth/cleanup/route';
import { saveProviderResult } from '@/lib/mediaPersistence';

const url = 'https://nano-gpt.com/asset';
const request = (body: object) => new NextRequest('https://kiosk.test/api/media-sessions', {
    method: 'POST', body: JSON.stringify(body),
});

describe('provider media without R2', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('USE_R2_PERSISTENCE', 'false');
        vi.stubEnv('NANOGPT_API_KEY_PUBLIC_AI', 'test');
        vi.stubEnv('DOWNLOAD_PROXY_ALLOWED_HOSTS', 'nano-gpt.com');
        download.mockResolvedValue({ buffer: Buffer.from('asset'), contentType: 'image/png' });
    });

    it('only acknowledges an existing provider result from the same account', async () => {
        const body = { mode: 'image', prompt: 'lake', resultUrl: url };
        expect((await POST(request(body))).status).toBe(400);
        expect(mediaSession.create).not.toHaveBeenCalled();
        mediaSession.create.mockResolvedValueOnce({ id: 'saved' });
        expect(await saveProviderResult('reader', 'image', 'lake', url)).toBe('saved');
        const where = { userId: 'reader', mode: 'image', storageProvider: 'NANOGPT', sourceProviderUrl: url };
        expect(mediaSession.create.mock.calls[0][0].data).toMatchObject(where);
        mediaSession.findFirst.mockResolvedValueOnce({ id: 'saved' });
        expect((await POST(request(body))).status).toBe(200);
        expect(mediaSession.findFirst.mock.calls[1][0].where).toEqual(where);
        expect(mediaSession.create).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['legacy', 'R2', null, undefined],
        ['backfilled', 'R2', url, undefined],
        ['verified', 'NANOGPT', url, { name: 'x-api-key', value: 'test' }],
    ])('downloads %s media with the appropriate headers', async (_, storageProvider, sourceProviderUrl, authHeader) => {
        mediaSession.findUnique.mockResolvedValueOnce({
            userId: 'reader', mode: 'image', resultUrl: url, sourceProviderUrl, storageProvider,
        });
        const response = await GET(request({}), { params: Promise.resolve({ id: 'saved' }) });
        expect(response.status).toBe(200);
        expect(download).toHaveBeenCalledWith(url, 'image/*', {
            allowedHosts: new Set(['nano-gpt.com']), authHeader,
        });
    });

    it('does not delete shared guest rows on logout', async () => {
        expect(await (await cleanup(request({ token: 'guest' }))).json()).toEqual({ cleaned: 0 });
        expect(mediaSession.deleteMany).not.toHaveBeenCalled();
    });
});
