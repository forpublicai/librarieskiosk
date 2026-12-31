import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import modelConfig from '@/config/models.json';
import { generateImage, generateMusic, submitVideoGeneration, pollVideoStatus, resolveNanogptAssetUrl, isNanogptHost, NANOGPT_BASE_URL } from './nanogpt';

describe('resolveNanogptAssetUrl', () => {
    it('resolves provider-relative content paths against the API base', () => {
        const relative = '/api/generate-video/content?model=grok-imagine-video&runId=abc&variant=video';
        expect(resolveNanogptAssetUrl(relative)).toBe(`${NANOGPT_BASE_URL}${relative}`);
    });

    it('passes absolute http(s) URLs through unchanged', () => {
        const absolute = 'https://storage.example.com/video.mp4';
        expect(resolveNanogptAssetUrl(absolute)).toBe(absolute);
    });

    it('returns undefined for empty/missing input', () => {
        expect(resolveNanogptAssetUrl(undefined)).toBeUndefined();
        expect(resolveNanogptAssetUrl(null)).toBeUndefined();
        expect(resolveNanogptAssetUrl('   ')).toBeUndefined();
    });
});

describe('isNanogptHost', () => {
    it('matches NanoGPT-hosted URLs only', () => {
        expect(isNanogptHost('https://nano-gpt.com/api/generate-video/content?x=1')).toBe(true);
        expect(isNanogptHost('https://storage.example.com/video.mp4')).toBe(false);
        expect(isNanogptHost('/api/generate-video/content')).toBe(false);
    });
});

describe('provider responses', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn());
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it.each([6, 10])('sends only the requested video fields for a %i-second clip', async (duration) => {
        vi.mocked(fetch).mockResolvedValueOnce(Response.json({ runId: 'clip' }));
        await submitVideoGeneration('A penguin on ice', modelConfig.video.model, 'test-key', duration);

        expect(fetch).toHaveBeenCalledTimes(1);
        const [url, options] = vi.mocked(fetch).mock.calls[0];
        expect(url).toBe('https://nano-gpt.com/api/generate-video');
        expect(options?.method).toBe('POST');
        expect(options?.headers).toEqual({ 'x-api-key': 'test-key', 'Content-Type': 'application/json' });
        expect(JSON.parse(String(options?.body))).toStrictEqual({
            prompt: 'A penguin on ice',
            model: 'lightricks/ltx-2.3/fast',
            showExplicitContent: false,
            duration: String(duration),
            aspect_ratio: '16:9',
            resolution: '720p',
        });
    });

    it.each([
        ['image', () => generateImage('lake', 'model', 'test')],
        ['music', () => generateMusic('piano', '', 'model', 'test')],
        ['video', () => submitVideoGeneration('lake', 'model', 'test')],
    ] as const)('submits %s once and keeps upstream details server-side', async (_, submit) => {
        vi.mocked(fetch).mockResolvedValueOnce(new Response('private provider detail', { status: 503 }));
        await expect(submit()).rejects.toMatchObject({ unavailable: true, message: expect.not.stringContaining('private') });
        expect(console.error).toHaveBeenCalledWith('NanoGPT request failed', 503, 'private provider detail');
        expect(fetch).toHaveBeenCalledTimes(1);
        vi.mocked(fetch).mockRejectedValueOnce(new Error('private transport detail'));
        await expect(submit()).rejects.toThrow('could not be reached');
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('retries a refused connection but never replays a POST after an HTTP response', async () => {
        vi.useFakeTimers();
        const refused = new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
        vi.mocked(fetch).mockRejectedValueOnce(refused)
            .mockResolvedValueOnce(Response.json({ data: [{ url: 'https://media.example/image' }] }));
        const image = generateImage('lake', 'model', 'test');
        await vi.runAllTimersAsync();
        expect(await image).toEqual({ url: 'https://media.example/image' });
        vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 429 }));
        await expect(generateImage('lake', 'model', 'test')).rejects.toMatchObject({ unavailable: true });
        expect(fetch).toHaveBeenCalledTimes(3);
    });

    it('keeps polling retries and strips terminal job details', async () => {
        vi.useFakeTimers();
        vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 429 }))
            .mockResolvedValueOnce(Response.json({ status: 'FAILED', error: 'internal', details: 'private' }));
        const status = pollVideoStatus('run', 'test');
        await vi.runAllTimersAsync();
        expect(await status).toEqual({ status: 'FAILED', error: 'Video generation failed. Please try again later.' });
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});
