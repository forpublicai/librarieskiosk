import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as chat } from '@/app/api/chat/route';
import { POST as code } from '@/app/api/code/route';
import { POST as music } from '@/app/api/music/route';
import { recentMessages, type Message } from '@/lib/messageLimits';
import modelConfig from '@/config/models.json';

const deduct = vi.hoisted(() => vi.fn());
const limit = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({
    requireActiveSession: async () => ({ user: { userId: 'reader', library: 'Sample' } }),
    isAuthResult: () => true,
}));
vi.mock('@/lib/credits', () => ({ deductCredits: deduct, calculateCredits: () => 1, logUsage: vi.fn() }));
vi.mock('@/lib/status', () => ({ requireApproved: async () => null }));
vi.mock('@/lib/rateLimit', () => ({ limitGeneration: limit }));
vi.mock('@/lib/promptPrivacy', () => ({ privacyResponse: async () => null }));
vi.mock('@/lib/mediaPersistence', () => ({}));

function request(body: object) {
    return new NextRequest('https://example.test', { method: 'POST', body: JSON.stringify(body) });
}

const prompt: Message = { role: 'user', content: 'Hello' };
const reply: Message = { role: 'assistant', content: 'Hi' };

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NANOGPT_API_KEY_SAMPLE', 'test-key');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('data: [DONE]')));
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

describe.each([
    ['chat', chat, 16_000, 128_000, 16_384],
    ['code', code, 32_000, 192_000, 24_576],
] as const)('%s', (mode, post, perMessage, total, maxTokens) => {
    it('sends the server instruction once before the unchanged turns with a server-controlled output cap', async () => {
        const followUp = { role: 'user', content: 'What should I read next?' };
        const messages = [{ role: 'system', content: 'discard' }, { ...prompt, extra: true }, reply, followUp];
        expect((await post(request({ messages, max_tokens: 99 }))).status).toBe(200);
        expect(fetch).toHaveBeenCalledOnce();
        const [url, init] = vi.mocked(fetch).mock.calls[0];
        expect(url).toBe('https://nano-gpt.com/api/v1/chat/completions');
        expect(init).toMatchObject({ method: 'POST', headers: {
            Authorization: 'Bearer test-key', 'Content-Type': 'application/json', Accept: 'text/event-stream',
        } });
        const config = mode === 'code' ? modelConfig.coding : modelConfig.chat;
        const body = JSON.parse(String(init?.body));
        expect(body.messages).toEqual([{ role: 'system', content: config.systemPrompt }, prompt, reply, followUp]);
        expect(body).toMatchObject({ stream: true, max_tokens: maxTokens });
    });

    it('accepts the exact text budget and rejects excessive or malformed messages before billing', async () => {
        const full = Array(total / perMessage).fill({ ...prompt, content: 'x'.repeat(perMessage) });
        for (const messages of [
            [...full, prompt], Array(81).fill(prompt), [{ ...prompt, content: 'x'.repeat(perMessage + 1) }],
            [{ role: 'system', content: 'discard' }], [{ ...prompt, role: 'tool' }], [{ ...prompt, content: [] }], [null],
            [prompt, reply], [{ ...prompt, content: '   ' }],
        ]) {
            expect((await post(request({ messages }))).status).toBe(400);
        }
        expect(limit).not.toHaveBeenCalled();
        expect(deduct).not.toHaveBeenCalled();
        expect(fetch).not.toHaveBeenCalled();
        expect((await post(request({ messages: full }))).status).toBe(200);
    });

    it('keeps complete recent turns without changing the visible history', () => {
        const history = [...Array(40).fill([prompt, reply]).flat(), prompt];
        expect(recentMessages(history, mode)).toEqual(history.slice(2));
        expect(history).toHaveLength(81);
        const long = { ...prompt, content: 'x'.repeat(perMessage) };
        const large = [...Array(total / perMessage).fill(long), prompt];
        expect(recentMessages(large, mode)).toEqual(large.slice(1));
        expect(recentMessages([{ ...prompt, content: long.content + 'x' }, reply, prompt], mode)).toEqual([prompt]);
    });

    it('retains long replies and their prompts up to the total character limit', async () => {
        const question = { ...prompt, content: 'x'.repeat(perMessage) };
        const answer = { ...reply, content: 'y'.repeat(total - perMessage - prompt.content.length) };
        const history = [question, answer, prompt];
        expect(recentMessages(history, mode)).toEqual(history);
        expect((await post(request({ messages: history }))).status).toBe(200);

        const over = [question, { ...answer, content: answer.content + 'y' }, prompt];
        expect(recentMessages(over, mode)).toEqual([prompt]);
        expect((await post(request({ messages: over }))).status).toBe(400);
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});

it('enforces the actual body size independently of content-length', async () => {
    const oversized = request({ messages: [prompt], extra: 'x'.repeat(800_000) });
    expect(oversized.headers.has('content-length')).toBe(false);
    expect((await chat(oversized)).status).toBe(413);
    expect(fetch).not.toHaveBeenCalled();
});

it('rejects invalid music input before deducting credits or generating audio', async () => {
    for (const body of [{ prompt: 'x'.repeat(4001) }, { prompt: 'jazz', lyrics: 'x'.repeat(12_001) }, { prompt: 'jazz', lyrics: {} }]) {
        expect((await music(request(body))).status).toBe(400);
    }
    expect(limit).not.toHaveBeenCalled();
    expect(deduct).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
});

it('returns the throttle response before spending credits or requesting a stream', async () => {
    limit.mockResolvedValueOnce(Response.json({ error: 'Please try again later.' }, {
        status: 429, headers: { 'Retry-After': '30' },
    }));
    const response = await code(request({ messages: [prompt] }));
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('30');
    expect(deduct).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
});
