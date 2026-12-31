import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('undici', async (importOriginal) => ({
    ...await importOriginal<typeof import('undici')>(),
    fetch: (...args: Parameters<typeof fetch>) => fetch(...args),
}));

vi.mock('server-only', () => ({}));

const dnsLookup = vi.hoisted(() => vi.fn());

vi.mock('dns/promises', () => ({
    lookup: dnsLookup,
}));

import {
    getR2Client, uploadBuffer,
    buildAttachmentDisposition,
    DownloadHostNotAllowedError,
    extensionForMime,
    fetchBytesFromUrl,
    mimeGlobForMode,
} from './storage';
import { getMediaReadUrl } from './mediaUrlCache';
import { getDownloadProxyAllowedHosts, getR2Env, resetR2EnvCache } from './env';

describe('storage download helpers', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.stubGlobal('fetch', vi.fn());
        dnsLookup.mockReset().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
        process.env.R2_ACCOUNT_ID = 'account';
        process.env.R2_ENDPOINT = 'https://account.r2.cloudflarestorage.com';
        process.env.R2_BUCKET = 'bucket';
        process.env.R2_ACCESS_KEY_ID = 'access';
        process.env.R2_SECRET_ACCESS_KEY = 'secret';
        process.env.R2_MAX_UPLOAD_BYTES = '1048576';
        resetR2EnvCache();
    });

    it('defaults signed URLs to 15 minutes and honors an explicit lifetime', () => {
        vi.stubEnv('R2_SIGNED_URL_TTL_SECONDS', undefined);
        expect(getR2Env().signedUrlTtlSeconds).toBe(900);
        resetR2EnvCache();
        vi.stubEnv('R2_SIGNED_URL_TTL_SECONDS', '1800');
        expect(getR2Env().signedUrlTtlSeconds).toBe(1800);
        vi.unstubAllEnvs();
    });

    it('maps music mode to audio MIME globs', () => {
        expect(mimeGlobForMode('image')).toBe('image/*');
        expect(mimeGlobForMode('music')).toBe('audio/*');
        expect(mimeGlobForMode('video')).toBe('video/*');
    });

    it('uses friendly media extensions for common provider MIME types', () => {
        expect(extensionForMime('audio/mpeg', 'music')).toBe('mp3');
        expect(extensionForMime('audio/wav', 'music')).toBe('wav');
        expect(extensionForMime('video/mp4', 'video')).toBe('mp4');
    });

    it('sanitizes attachment filenames for header safety', () => {
        const disposition = buildAttachmentDisposition('bad"\r\nname.mp3');
        expect(disposition).toContain('filename="bad___name.mp3"');
        expect(disposition).toContain("filename*=UTF-8''bad%22%0D%0Aname.mp3");
    });

    it('parses download proxy allowed hosts and fails closed when unset', () => {
        delete process.env.DOWNLOAD_PROXY_ALLOWED_HOSTS;
        expect(() => getDownloadProxyAllowedHosts()).toThrow('DOWNLOAD_PROXY_ALLOWED_HOSTS');

        process.env.DOWNLOAD_PROXY_ALLOWED_HOSTS = 'https://cdn.example.com, media.example.org ';
        expect(getDownloadProxyAllowedHosts()).toEqual(new Set(['cdn.example.com', 'media.example.org']));
    });

    it('rejects non-allowlisted original hosts before fetching', async () => {
        await expect(
            fetchBytesFromUrl('https://evil.example/file.mp3', 'audio/*', {
                allowedHosts: new Set(['allowed.example']),
            })
        ).rejects.toBeInstanceOf(DownloadHostNotAllowedError);
        expect(fetch).not.toHaveBeenCalled();
        expect(dnsLookup).not.toHaveBeenCalled();
    });

    it('rejects redirects to non-allowlisted hosts before reading the body', async () => {
        const fetchMock = vi.mocked(fetch);
        fetchMock.mockResolvedValue(new Response(null, {
            status: 302,
            headers: { location: 'https://evil.example/file.mp3' },
        }));

        await expect(
            fetchBytesFromUrl('https://allowed.example/file.mp3', 'audio/*', {
                allowedHosts: new Set(['allowed.example']),
            })
        ).rejects.toBeInstanceOf(DownloadHostNotAllowedError);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('forwards the auth header only on the first hop and drops it across redirects', async () => {
        const fetchMock = vi.mocked(fetch);
        fetchMock
            .mockResolvedValueOnce(new Response(null, {
                status: 302,
                headers: { location: 'https://cdn.example/video.mp4' },
            }))
            .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), {
                status: 200,
                headers: { 'content-type': 'video/mp4' },
            }));

        const result = await fetchBytesFromUrl(
            'https://nano-gpt.com/api/generate-video/content?runId=abc&variant=video',
            'video/*',
            { authHeader: { name: 'x-api-key', value: 'secret-key' } }
        );

        expect(result.contentType).toBe('video/mp4');
        expect(fetchMock).toHaveBeenCalledTimes(2);

        const firstHeaders = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
        expect(firstHeaders['x-api-key']).toBe('secret-key');

        // The key must never follow the redirect to the storage/CDN host.
        const secondHeaders = fetchMock.mock.calls[1][1]?.headers as Record<string, string>;
        expect(secondHeaders['x-api-key']).toBeUndefined();
    });

    it('uses expiring signed URLs and short private caching even with a public base', async () => {
        vi.stubEnv('R2_PUBLIC_BASE_URL', 'https://public.example');
        resetR2EnvCache();
        const send = vi.spyOn(getR2Client(), 'send').mockResolvedValue({} as never);
        await uploadBuffer('media/image/test.png', Buffer.from('bytes'), 'image/png');
        expect(send).toHaveBeenCalledWith(expect.objectContaining({
            input: expect.objectContaining({ CacheControl: 'private, max-age=300' }),
        }));
        const read = await getMediaReadUrl('media/image/test.png');
        expect(read.public).toBe(false);
        expect(Date.parse(read.expiresAt)).toBeGreaterThan(Date.now());
        const url = new URL(read.url);
        expect(url.hostname).toBe('account.r2.cloudflarestorage.com');
        expect(url.searchParams.get('response-cache-control')).toBe('private, max-age=300');
        expect(url.searchParams.has('X-Amz-Signature')).toBe(true);
        vi.unstubAllEnvs();
    });

    it.each(['100.64.0.1', '100.127.255.254', '64:ff9b::1', '::ffff:100.64.0.2', 'fe90::1'])(
        'rejects a special address in DNS answers (%s)', async address => {
            dnsLookup.mockResolvedValueOnce([{ address, family: address.includes(':') ? 6 : 4 }]);
            await expect(fetchBytesFromUrl('https://media.example/test')).rejects.toThrow('public address');
            expect(fetch).not.toHaveBeenCalled();
        }
    );

    it('stops reading and cancels an undeclared oversized body', async () => {
        const cancel = vi.fn();
        const stream = new ReadableStream({
            pull(controller) { controller.enqueue(new Uint8Array(600_000)); },
            cancel,
        });
        vi.mocked(fetch).mockResolvedValueOnce(new Response(stream));
        await expect(fetchBytesFromUrl('https://media.example/file')).rejects.toThrow('exceeds cap');
        expect(cancel).toHaveBeenCalledOnce();
        expect(dnsLookup).toHaveBeenCalledOnce();
        expect(fetch).toHaveBeenCalledWith('https://media.example/file', expect.objectContaining({
            dispatcher: expect.anything(), redirect: 'manual',
        }));
    });
});
