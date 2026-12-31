import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import modelConfig from '@/config/models.json';
import { checkText, decide, localDecision } from './promptPrivacy';

vi.mock('server-only', () => ({}));

const { flash, mini, questions } = modelConfig.privacy;
const fetchMock = vi.fn<typeof fetch>();
const fakeKey = 'sk-' + 'p1'.repeat(24);

function scores(secret = 0, number = 0, personal = 0) {
    const value = (noul: number) => ({ type: 'noul', noul });
    return Response.json({ answers: { secret: value(secret), number: value(number), private: value(personal) } });
}

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('PROMPT_PRIVACY_CHECK', undefined);
    vi.stubGlobal('fetch', fetchMock.mockReset());
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

describe('narrow local check', () => {
    it.each([
        fakeKey, 'sk-proj-' + 'a2'.repeat(42), 'ghp_' + 'x3'.repeat(18),
        'AIza' + '4' + 'q'.repeat(34), 'Bearer ' + '5' + 'e'.repeat(42),
        'AKIA' + 'T6'.repeat(8), 'sk_live_' + 'm7'.repeat(12),
        'github_pat_' + 'n8'.repeat(25), 'xoxb-' + 'v9'.repeat(18),
        'Bearer YOUR_ACCESS_TOKEN_HERE and ' + fakeKey,
    ])('recognizes a literal key before sending any field (#%#)', async (key) => {
        expect(await checkText(['lyrics', 'const value = ' + key], 'branch')).toEqual({ privacy: 'secret', canSendAnyway: false });
        expect(fetchMock).not.toHaveBeenCalled();
    });
    it.each([
        '4111 1111 1111 1111 12/30', '378282246310005',
        '3782-822463-10005', '3782 822463 10005', '5555555555554444', '2223 0000 4840 0011',
        '6011-1111-1111-1117', 'Test my validator with 4242 4242 4242 4242',
    ])('blocks a valid card (#%#)', text => {
        expect(localDecision(text)).toBe('number');
    });
    it.each([
        'Order 295-13-4012', 'order 0000008725712345', 'order 8300000000001958',
        'api_key = os.getenv("WEATHER_KEY")', '4111111111111112', '4111 1111-1111 1111',
        '4111 1111\n1111 1111', 'tracking 9400 1000 0000 0000 0000 00', 'Pi is 3.14159265358979323846',
        'Sort these: 12 45 78 23 56 89 34 90 11 67 42 38 71 29',
        'Phone list\n555-201-3344\n555-201-7788\n555-201-9912',
        '555-011-2952\n555-012-2953', '555-011-2952\n555-012-2953\n555-201-3344\n555-201-7788\n555-201-9912',
        '1950\n1951\n1952\n1953\n1954\n1955\n1956\n1957\n1958\n1959',
        'Is 978-0-306-40615-7 a good ISBN?', '9780000000040', '9780000000040\n'.repeat(10),
        'https://example.org/articles/risk-management-for-small-business',
        'https://libguides.example.edu/task-based-language-teaching-methods',
        'https://example.org/risk-management-for-small-business-2026',
        '.task-list-container-wrapper { display: flex }', '.desk-reservation-form-heading',
        '.task-list-container-wrapper-2026', '.risk-bar-chart-component-2026',
        'Bearer YOUR_ACCESS_TOKEN_HERE', 'Bearer YOUR_TOKEN', 'OPENAI_API_KEY=sk-your-api-key-goes-here',
    ])('leaves ordinary text and ambiguous numbers to d3 (#%#)', async text => {
        fetchMock.mockResolvedValueOnce(scores());
        expect(await checkText([text], 'branch')).toBeNull();
        expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).state).toBe(text);
    });
    it('disables both checks with one explicit switch', async () => {
        vi.stubEnv('PROMPT_PRIVACY_CHECK', 'false');
        expect(await checkText([fakeKey, 'hello'], '')).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('frozen decisions', () => {
    it.each([[flash, 0.5], [mini, 0.35]] as const)('uses inclusive thresholds and prioritizes blocks for %o', (model, warn) => {
        const base = { secret: 0.499, number: 0.499, private: warn };
        expect(decide({ ...base, private: warn - 0.001 }, model)).toBeNull();
        expect(decide(base, model)).toEqual({ privacy: 'warn', canSendAnyway: true });
        expect(decide({ ...base, private: 0.99 }, model)).toEqual({ privacy: 'warn', canSendAnyway: true });
        for (const privacy of ['secret', 'number']) {
            for (const score of [0.5, 0.89, 0.90]) {
                expect(decide({ ...base, [privacy]: score }, model)).toEqual({ privacy, canSendAnyway: score < 0.9 });
            }
        }
        expect(decide({ secret: 0.6, number: 0.95, private: 1 }, model)).toEqual({ privacy: 'number', canSendAnyway: false });
    });

    it('sends the exact kiosk request without a billing wait, then uses Mini’s own threshold', async () => {
        fetchMock.mockResolvedValueOnce(new Response('', { status: 429 })).mockResolvedValueOnce(scores(0, 0, 0.4));
        expect(await checkText(['hello'], 'branch')).toEqual({ privacy: 'warn', canSendAnyway: true });
        expect(fetchMock.mock.calls).toEqual(['vllm-sr/decision-medium', 'vllm-sr/decision-small'].map(model => [
            'https://nano-gpt.com/api/v1/systemone',
            {
                method: 'POST',
                headers: { Authorization: 'Bearer branch', 'Content-Type': 'application/json', 'x-nanogpt-api-key-masking': 'off' },
                body: JSON.stringify({ model, state: 'hello', questions }),
                redirect: 'error', cache: 'no-store', signal: expect.any(AbortSignal),
            },
        ]));
    });
    it.each([
        () => new Response('unavailable', { status: 503 }),
        () => new Response('{'),
        () => Response.json({ answers: {} }),
        () => scores(-1), () => scores(0, 2),
        () => Response.json({ answers: { secret: { type: 'noul', noul: '0' } } }),
        () => { const res = scores(); res.headers.set('x-nanogpt-api-key-masking', 'on'); return res; },
    ])('falls back on a bad Flash response (#%#)', async (bad) => {
        fetchMock.mockResolvedValueOnce(bad()).mockResolvedValueOnce(scores(0, 0.8));
        expect(await checkText(['message'], 'branch')).toEqual({ privacy: 'number', canSendAnyway: true });
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    it.each([[429, 503], [200, 200]])('logs only model and HTTP status on failure (%i, %i)', async (first, second) => {
        const text = 'private test input';
        fetchMock.mockResolvedValueOnce(new Response(text, { status: first }))
            .mockResolvedValueOnce(Response.json({ error: text }, { status: second }));
        expect(await checkText([text], 'branch')).toEqual({ privacy: 'hold', canSendAnyway: true });
        expect(vi.mocked(console.warn).mock.calls).toEqual([[flash.model, first], [mini.model, second]]);
    });
    it('offers a choice when both models fail or no key is configured', async () => {
        fetchMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response('', { status: 503 }));
        for (const key of ['branch', '']) {
            expect(await checkText(['hello'], key)).toEqual({ privacy: 'hold', canSendAnyway: true });
        }
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    it('checks overlapping Unicode parts together and keeps the strongest note', async () => {
        const text = '🍎'.repeat(8500) + 'end';
        fetchMock.mockImplementation(async (_, init) => {
            const { state } = JSON.parse(String(init?.body));
            return state.endsWith('end') ? scores(1) : scores(0, 0, 1);
        });
        const pending = checkText([text], 'branch');
        expect(fetchMock).toHaveBeenCalledTimes(5);
        expect(await pending).toEqual({ privacy: 'secret', canSendAnyway: false });
        const parts = fetchMock.mock.calls.map(([, init]) => Array.from(JSON.parse(String(init?.body)).state));
        expect(parts.every(p => p.length <= 2200)).toBe(true);
        expect(parts.flatMap((part, i) => part.slice(i ? 256 : 0)).join('')).toBe(text);
    });
});
