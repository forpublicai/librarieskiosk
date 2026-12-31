import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as chat } from './chat/route';
import { POST as code } from './code/route';
import { POST as guide } from './guide/route';
import { POST as image } from './image/route';
import { POST as music } from './music/route';
import { POST as video } from './video/route';

const { auth, charged, logged, saved, reserved, generated, stream } = vi.hoisted(() => ({
    auth: vi.fn(), charged: vi.fn(), logged: vi.fn(), saved: vi.fn(), reserved: vi.fn(), generated: vi.fn(), stream: vi.fn(),
}));
const user = { role: 'PATRON', userId: 'reader', library: 'Pottsboro, TX', jti: 'one' };
const limitGeneration = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@/lib/rateLimit', () => ({ limitGeneration }));
vi.mock('@/lib/auth', () => ({
    requireActiveSession: auth, requireAuth: auth, requirePersonalAuth: auth, isAuthResult: () => true,
}));
vi.mock('@/lib/status', () => ({ requireApproved: () => null }));
vi.mock('@/lib/env', () => ({ isR2Enabled: () => true }));
vi.mock('@/lib/credits', () => ({ calculateCredits: () => 1, deductCredits: charged, logUsage: logged }));
vi.mock('@/lib/guideQuota', () => ({ reserveGuideExchange: reserved }));
vi.mock('@/lib/mediaPersistence', () => ({
    saveProviderResult: saved, persistImageResult: saved, persistMusicResult: saved, createPendingVideoSession: saved,
}));
vi.mock('@/lib/nanogpt', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/nanogpt')>(),
    chatStream: stream, chatComplete: generated, generateImage: generated, generateMusic: generated, submitVideoGeneration: generated,
}));

const send = (body: unknown, confirm = false) => new NextRequest('https://example.test/api', {
    method: 'POST',
    headers: {
        authorization: 'Bearer session', ...(confirm && { 'x-privacy-confirmed': '1' }),
    },
    body: JSON.stringify(body),
});
const message = (content: unknown) => ({ role: 'user', content });
const text = 'private test input';
const fetchMock = vi.fn<typeof fetch>();
const answer = (number = 0, personal = 0, secret = 0) => Response.json({
    answers: {
        secret: { type: 'noul', noul: secret }, number: { type: 'noul', noul: number }, private: { type: 'noul', noul: personal },
    },
});

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('PROMPT_PRIVACY_CHECK', undefined);
    vi.stubEnv('NANOGPT_API_KEY_POTTSBORO_TX', 'local-branch');
    vi.stubEnv('NANOGPT_API_KEY', 'generic');
    vi.stubGlobal('fetch', fetchMock.mockReset().mockImplementation(async () => answer(1)));
    auth.mockResolvedValue({ user });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

async function stopped(response: Response, privacy: string, canSendAnyway = false) {
    expect(response.status).toBe(422);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ privacy, canSendAnyway });
    for (const effect of [charged, logged, saved, reserved, generated, stream, console.error]) {
        expect(effect).not.toHaveBeenCalled();
    }
}

const routes = [
    ['chat', chat, { messages: [message(text)] }],
    ['code', code, { messages: [message(text)] }],
    ['guide', guide, { tool: 'chat', question: text, tier: 1 }],
    ['image', image, { prompt: text }],
    ['music', music, { prompt: 'piano', lyrics: text }],
    ['video', video, { prompt: text }],
] as const;

it.each(routes)('%s returns the request limit before calling d3', async (_, post, body) => {
    const limited = Response.json({ error: 'Try later' }, { status: 429 });
    limitGeneration.mockResolvedValueOnce(limited);
    expect(await post(send(body))).toBe(limited);
    expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
    ['chat', chat, { messages: [message('x'.repeat(16_001))] }],
    ['code', code, { messages: [message('x'.repeat(32_001))] }],
    ['guide', guide, { tool: 'chat', question: 'x'.repeat(2001) }],
    ['image', image, { prompt: 'x'.repeat(16_001) }],
    ['music', music, { prompt: 'piano', lyrics: 'x'.repeat(12_001) }],
    ['video', video, { prompt: 'x'.repeat(16_001) }],
] as const)('%s rejects oversized input before counting a request or calling d3', async (_, post, body) => {
    expect((await post(send(body))).status).toBe(400);
    expect(limitGeneration).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
});

describe.each(['PATRON', 'GUEST'])('%s generation', role => {
    it.each(routes)('%s stops before any side effects', async (name, post, body) => {
        auth.mockResolvedValue({ user: { ...user, role } });
        fetchMock.mockImplementation(async (_, init) => answer(Number(JSON.parse(String(init?.body)).state === text)));
        await stopped(await post(send(body)), 'number');
        for (const [, init] of fetchMock.mock.calls) {
            expect(init?.headers).toMatchObject({ Authorization: name === 'guide' ? 'Bearer generic' : 'Bearer local-branch' });
        }
    });
});

it('holds a paid request at the two deadlines, without charging or logging the draft', async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), ms);
        return controller.signal;
    });
    fetchMock.mockImplementation((_, init) => new Promise((_, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new Error(text)));
    }));
    const pending = code(send({ messages: [message(text)] }));
    await vi.advanceTimersByTimeAsync(1499);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).model).toBe('vllm-sr/decision-small');
    await vi.advanceTimersByTimeAsync(2499);
    expect(fetchMock.mock.calls[1][1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await stopped(await pending, 'hold', true);
    expect(vi.mocked(console.warn).mock.calls).toEqual([['vllm-sr/decision-medium', 0], ['vllm-sr/decision-small', 0]]);
});

it.each([
    ['secret', 0.7, 0, 0],
    ['number', 0, 0.8, 0],
    ['warn', 0, 0, 0.99],
    ['hold', 0, 0, 0],
] as const)('only skips the confirmed resend for %s', async (reason, secret, number, personal) => {
    fetchMock.mockImplementation(async () => reason === 'hold'
        ? new Response('', { status: 503 }) : answer(number, personal, secret));
    const body = { messages: [message(text)] };
    await stopped(await code(send(body)), reason, true);
    fetchMock.mockClear();
    stream.mockResolvedValueOnce(new Response('data: [DONE]\n\n').body);
    expect((await code(send(body, true))).status).toBe(200);
    expect(charged).toHaveBeenCalledOnce();
    expect(stream).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    vi.clearAllMocks();
    await stopped(await code(send({ messages: [...body.messages, message('another')] })), reason, true);
    expect(fetchMock).toHaveBeenCalled();
});

it('checks music lyrics locally before sending the style', async () => {
    const key = 'sk-' + 'a7'.repeat(25);
    await stopped(await music(send({ prompt: 'piano', lyrics: key })), 'secret');
    expect(fetchMock).not.toHaveBeenCalled();
});

it.each([chat, code])('rejects non-text content even on a confirmed request (#%#)', async post => {
    const messages = [message([{ type: 'input_text', text }])];
    expect((await post(send({ messages }, true))).status).toBe(400);
    expect(stream).not.toHaveBeenCalled();
    expect(charged).not.toHaveBeenCalled();
});

it.each([chat, code])('checks only the newest patron message (#%#)', async post => {
    const messages = [
        message('old question 4111 1111 1111 1111'),
        { role: 'assistant', content: 'Test card 4111 1111 1111 1111' },
        message('Explain the example'),
    ];
    fetchMock.mockResolvedValueOnce(answer());
    stream.mockResolvedValueOnce(new Response('data: [DONE]\n\n').body);
    expect((await post(send({ messages }))).ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).state).toBe('Explain the example');
    expect(stream.mock.calls[0][0].slice(-3)).toEqual(messages);
});

it('keeps generation in routes covered by the shared prompt check', () => {
    const covered = routes.map(([name]) => 'app/api/' + name + '/route.ts');
    const violations = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter(path => {
        if (!/\.[jt]sx?$/.test(path) || path.includes('.test.') || path.startsWith('generated/')) return false;
        if (['lib/nanogpt.ts', 'lib/promptPrivacy.ts'].includes(path)) return false;
        const source = readFileSync('src/' + path, 'utf8');
        if (/NANOGPT_BASE_URL|nano-gpt\.com/.test(source)) return true;
        if (!/\b(chatStream|chatComplete|generateImage|generateMusic|submitVideoGeneration)\b/.test(source)) return false;
        return !covered.includes(path) || !source.includes('await privacyResponse(');
    });
    expect(violations).toEqual([]);
});
