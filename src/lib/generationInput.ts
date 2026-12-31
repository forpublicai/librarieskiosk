import 'server-only';

import { NextResponse } from 'next/server';
import { MAX_MESSAGES, messageLimits, type ChatMode, type Message } from '@/lib/messageLimits';

function invalid(error: string, status = 400) {
    return NextResponse.json({ error }, { status });
}

export async function readGenerationBody(request: Request, maxChars: number) {
    // Allow escaped UTF-16 plus JSON framing. Enforce the byte limit even
    // when a streaming request has no Content-Length.
    const maxBytes = 6 * maxChars + 4096;
    const tooLarge = () => invalid('This request is too long. Please shorten it and try again.', 413);
    if (Number(request.headers.get('content-length')) > maxBytes) return tooLarge();
    const reader = request.body?.getReader();
    if (!reader) return invalid('Invalid JSON body');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxBytes) {
                void reader.cancel().catch(() => {});
                return tooLarge();
            }
            chunks.push(value);
        }
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (body && typeof body === 'object' && !Array.isArray(body)) {
            return body as Record<string, unknown>;
        }
    } catch {
        return invalid('Invalid JSON body');
    }
    return invalid('Expected a JSON object');
}

export async function readMessages(request: Request, mode: ChatMode) {
    const limits = messageLimits[mode];
    const body = await readGenerationBody(request, limits.total);
    if (body instanceof NextResponse) return body;
    if (!Array.isArray(body.messages)) return invalid('Messages array is required');

    const messages: Message[] = [];
    let total = 0;
    for (const message of body.messages) {
        if (message?.role === 'system') continue;
        if ((message?.role !== 'user' && message?.role !== 'assistant') || typeof message.content !== 'string') {
            return invalid('Expected a user or assistant message with text.');
        }
        const { role, content } = message;
        total += content.length;
        if (role === 'user' && content.length > limits.perMessage) {
            return invalid(`Please keep each of your messages to ${limits.perMessage} characters or fewer.`);
        }
        if (messages.length >= MAX_MESSAGES || total > limits.total) {
            return invalid('This conversation is too long. Please start a new one.');
        }
        messages.push({ role, content });
    }
    if (!messages.length) return invalid('Messages array is required');
    const last = messages[messages.length - 1];
    if (last.role !== 'user' || !last.content.trim()) return invalid('A message is required');
    return messages;
}

export async function readVisualPrompt(request: Request) {
    const maxChars = messageLimits.chat.perMessage;
    const body = await readGenerationBody(request, maxChars);
    if (body instanceof NextResponse) return body;
    const { prompt, duration } = body;
    if (typeof prompt !== 'string' || !prompt.trim()) return invalid('A prompt is required');
    if (prompt.length > maxChars) return invalid(`Please keep your prompt to ${maxChars} characters or fewer.`);
    return { prompt, duration };
}
