/**
 * nano-gpt API Client
 * 
 * All AI generation routes through this module.
 * The API key is server-side only — never exposed to the browser.
 */

export const NANOGPT_BASE_URL = 'https://nano-gpt.com';
export const NANOGPT_HOST = 'nano-gpt.com';

/**
 * Some video models (notably grok-imagine-video) report the finished asset as a
 * NanoGPT-relative content path, e.g.
 *   /api/generate-video/content?model=...&runId=...&variant=video
 * rather than an absolute storage URL. A relative path makes `new URL()` /
 * `fetch()` throw `Invalid URL`, which previously killed the R2 finalize step
 * AFTER the provider had already billed (credits burned, no playable video).
 *
 * Resolve relative paths against the API base. Absolute http(s) URLs (returned
 * by models like veo/kling) pass through unchanged.
 */
export function resolveNanogptAssetUrl(url: string | null | undefined): string | undefined {
    if (!url) return undefined;
    const trimmed = url.trim();
    if (!trimmed) return undefined;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    try {
        return new URL(trimmed, `${NANOGPT_BASE_URL}/`).toString();
    } catch {
        return undefined;
    }
}

/** True when `url` is hosted on NanoGPT's own domain (auth-bearing content proxy). */
export function isNanogptHost(url: string): boolean {
    try {
        return new URL(url).hostname.toLowerCase().replace(/\.$/, '') === NANOGPT_HOST;
    } catch {
        return false;
    }
}

/**
 * Resolve the NanoGPT API key for a given library.
 * Falls back to NANOGPT_API_KEY when no per-library key is set.
 * Library name is slugged: uppercase, non-alphanumerics collapsed to `_`.
 * E.g. "Pottsboro, TX" -> NANOGPT_API_KEY_POTTSBORO_TX.
 */
export function getNanogptKey(library: string | null | undefined): string {
    if (library) {
        const slug = library.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
        const scoped = process.env[`NANOGPT_API_KEY_${slug}`];
        if (scoped) return scoped;
    }
    return process.env.NANOGPT_API_KEY || '';
}

// Generic key for cross-library features (e.g. the Learning Guide) that should
// not bill against any one library's NanoGPT account.
export function getGenericNanogptKey(): string {
    return process.env.NANOGPT_API_KEY || '';
}

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 1000;

async function sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export class ProviderError extends Error {
    constructor(message: string, readonly unavailable = false) {
        super(message);
    }
}

function failed(message: string, detail: unknown, status?: number): ProviderError {
    console.error('NanoGPT request failed', status, detail);
    const unavailable = status === 429 || (status ?? 0) >= 500 ||
        (typeof detail === 'string' && detail.includes('server_error'));
    return new ProviderError(message, unavailable);
}

// A refused connection never sent the request. After a POST may have
// reached the provider, only read-only status polls are safe to replay.
async function providerFetch(url: string, options: RequestInit): Promise<Response> {
    const polling = options.method === 'GET';
    for (let attempt = 0; ; attempt++) {
        let response: Response | undefined;
        try {
            response = await fetch(url, options);
        } catch (error) {
            const cause = error instanceof Error ? error.cause as NodeJS.ErrnoException | undefined : undefined;
            if (options.signal?.aborted || attempt === MAX_RETRIES || (!polling && cause?.code !== 'ECONNREFUSED')) {
                throw failed('The service could not be reached. Please try again later.', error);
            }
        }
        if (response?.ok) return response;
        if (response) {
            const status = response.status;
            const detail = await response.text().catch(() => 'Could not read error');
            if (!polling || attempt === MAX_RETRIES || (status < 500 && status !== 429)) {
                const message = status === 400
                    ? 'Prompt declined. Please try a different prompt.'
                    : 'The service could not complete your request. Please try again later.';
                throw failed(message, detail, status);
            }
        }
        await sleep(RETRY_DELAY_MS * 2 ** attempt);
    }
}

async function providerJson(response: Response) {
    try {
        return await response.json();
    } catch (error) {
        throw failed('The service returned an unreadable response. Please try again later.', error);
    }
}

// ---------------------
// Chat Completions (non-streaming)
// ---------------------
export async function chatComplete(
    messages: Array<{ role: string; content: string }>,
    model: string,
    apiKey: string,
    options?: { maxTokens?: number }
): Promise<string> {
    const body: Record<string, unknown> = { model, messages, stream: false };
    if (options?.maxTokens != null) body.max_tokens = options.maxTokens;

    const response = await providerFetch(
        `${NANOGPT_BASE_URL}/api/v1/chat/completions`,
        {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
        }
    );

    const data = await providerJson(response);
    return data.choices?.[0]?.message?.content ?? '';
}

// ---------------------
// Chat Completions (SSE Streaming)
// ---------------------
export async function chatStream(
    messages: Array<{ role: string; content: string }>,
    model: string,
    apiKey: string,
    maxTokens: number
): Promise<ReadableStream> {
    const response = await providerFetch(
        `${NANOGPT_BASE_URL}/api/v1/chat/completions`,
        {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
                'Accept': 'text/event-stream',
            },
            body: JSON.stringify({
                model,
                messages,
                stream: true,
                max_tokens: maxTokens,
            }),
        }
    );

    if (!response.body) {
        throw new Error('No response body from chat API');
    }

    return response.body;
}

// ---------------------
// Image Generation
// ---------------------
export interface ImageResult {
    url?: string;
    b64_json?: string;
}

export async function generateImage(
    prompt: string,
    model: string,
    apiKey: string
): Promise<ImageResult> {
    const response = await providerFetch(
        `${NANOGPT_BASE_URL}/api/v1/images/generations`,
        {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model,
                prompt,
                n: 1,
                size: '1024x1024',
                response_format: 'url',
            }),
        }
    );

    const data = await providerJson(response);
    return data.data?.[0] || {};
}

// ---------------------
// Video Generation (Async + Polling)
// ---------------------
export interface VideoSubmitResult {
    runId: string;
    status: string;
    cost?: number;
}

export async function submitVideoGeneration(
    prompt: string,
    model: string,
    apiKey: string,
    duration: number = 5
): Promise<VideoSubmitResult> {
    const response = await providerFetch(
        `${NANOGPT_BASE_URL}/api/generate-video`,
        {
            method: 'POST',
            headers: {
                'x-api-key': apiKey,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                prompt,
                model,
                showExplicitContent: false,
                duration: String(duration),
                aspect_ratio: '16:9',
                resolution: '720p',
            }),
        }
    );

    const data = await providerJson(response);
    const normalizedRunId =
        data.runId ||
        data.id ||
        data.requestId ||
        data.data?.runId ||
        data.data?.id ||
        data.data?.requestId;

    if (!normalizedRunId) {
        throw failed('The video could not be started.', data);
    }

    return {
        runId: normalizedRunId,
        status: data.status || data.data?.status || 'IN_QUEUE',
        cost: data.cost,
    };
}

export interface VideoStatusResult {
    status: string;
    videoUrl?: string;
    error?: string;
    details?: string;
}

export async function pollVideoStatus(
    runId: string,
    apiKey: string
): Promise<VideoStatusResult> {
    const response = await providerFetch(
        `${NANOGPT_BASE_URL}/api/video/status?requestId=${encodeURIComponent(runId)}`,
        {
            method: 'GET',
            signal: AbortSignal.timeout(10_000),
            headers: {
                'x-api-key': apiKey,
            },
        }
    );

    const result = await providerJson(response);
    const data = result.data || result;

    const rawVideoUrl = data.output?.video?.url || data.videoUrl || result.videoUrl;

    const problem = data.error || data.userFriendlyError || data.details || result.error;
    if (problem) console.error('NanoGPT video status', problem);
    return {
        status: data.status || result.status || 'UNKNOWN',
        // Normalize provider-relative content paths to absolute URLs so the R2
        // finalize step (and the client fallback) can actually fetch the asset.
        videoUrl: resolveNanogptAssetUrl(rawVideoUrl),
        error: problem ? 'Video generation failed. Please try again later.' : undefined,
    };
}

// ---------------------
// Music Generation
// ---------------------
export interface MusicResult {
    audioUrl?: string;
    audioBuffer?: ArrayBuffer;
    contentType?: string;
}

interface TtsStatusParams {
    runId: string;
    model: string;
    apiKey: string;
    cost?: number;
    paymentSource?: string;
    isApiRequest?: boolean;
    /**
     * Total wall-clock budget for polling. The loop stops and throws a timeout
     * BEFORE this elapses so the caller's catch (e.g. the music route's credit
     * refund) runs instead of the serverless platform killing the request
     * mid-poll — which would leave credits deducted with no refund.
     */
    budgetMs?: number;
}

const DEFAULT_TTS_POLL_BUDGET_MS = 120_000;

async function pollTtsStatus(params: TtsStatusParams): Promise<MusicResult> {
    const delayMs = 3000;
    const deadline = Date.now() + (params.budgetMs ?? DEFAULT_TTS_POLL_BUDGET_MS);

    while (true) {
        const search = new URLSearchParams({
            runId: params.runId,
            model: params.model,
        });

        if (typeof params.cost === 'number') {
            search.set('cost', String(params.cost));
        }
        if (params.paymentSource) {
            search.set('paymentSource', params.paymentSource);
        }
        if (typeof params.isApiRequest === 'boolean') {
            search.set('isApiRequest', String(params.isApiRequest));
        }

        const response = await providerFetch(
            `${NANOGPT_BASE_URL}/api/tts/status?${search.toString()}`,
            {
                method: 'GET',
                headers: {
                    'x-api-key': params.apiKey,
                },
            }
        );

        const data = await providerJson(response);
        const statusRaw = data.status || data.data?.status || '';
        const status = String(statusRaw).toLowerCase();
        const audioUrl = data.audioUrl || data.url || data.data?.audioUrl || data.data?.url;

        if (status === 'completed' && audioUrl) {
            return { audioUrl };
        }

        if (status === 'error' || status === 'failed' || status === 'canceled') {
            throw failed('Music generation failed. Please try again later.', data.error || data.userFriendlyError || data);
        }

        // Make one final check then stop if the next sleep would exceed the budget.
        if (Date.now() + delayMs >= deadline) break;
        await sleep(delayMs);
    }

    throw new Error('Music generation timed out while waiting for completion');
}

export async function generateMusic(
    prompt: string,
    lyrics: string,
    model: string,
    apiKey: string,
    duration: number = 10,
    pollBudgetMs?: number
): Promise<MusicResult> {
    const promptText = (prompt || '').trim();
    const lyricsText = (lyrics || '').trim();
    const input = lyricsText
        ? `${promptText}\n\nLyrics:\n${lyricsText}`.trim()
        : promptText;

    if (!input) {
        throw new Error('Music input is required');
    }

    const response = await providerFetch(
        `${NANOGPT_BASE_URL}/api/v1/audio/speech`,
        {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                input,
                voice: 'af_bella',
                speed: 1,
                model,
                duration,
                sampleRate: 44100,
                bitrate: 128,
            }),
        }
    );

    const contentType = response.headers.get('content-type') || '';

    if (contentType.includes('application/json')) {
        const data = await providerJson(response);
        const directAudioUrl =
            data.audioUrl ||
            data.url ||
            data.data?.audioUrl ||
            data.data?.url;

        if (directAudioUrl) {
            return { audioUrl: directAudioUrl };
        }

        const runId = data.runId || data.id || data.requestId;
        const status = String(data.status || '').toLowerCase();
        if (runId && (status === 'pending' || status === 'in_progress' || status === 'in_queue' || !status)) {
            return pollTtsStatus({
                runId,
                model,
                apiKey,
                cost: typeof data.cost === 'number' ? data.cost : undefined,
                paymentSource: typeof data.paymentSource === 'string' ? data.paymentSource : undefined,
                isApiRequest: true,
                budgetMs: pollBudgetMs,
            });
        }

        throw failed('No music was returned. Please try again later.', data);
    } else {
        const buffer = await response.arrayBuffer().catch(error => {
            throw failed('The music could not be loaded. Please try again later.', error);
        });
        return { audioBuffer: buffer, contentType };
    }
}
