export const messageLimits = {
    chat: { perMessage: 16_000, total: 64_000, maxTokens: 4096 },
    code: { perMessage: 32_000, total: 96_000, maxTokens: 8192 },
};
export const MAX_MESSAGES = 80;
export type ChatMode = keyof typeof messageLimits;
export type Message = { role: 'user' | 'assistant'; content: string };

// Send a suffix starting with a user turn. Keep the latest prompt intact so
// the server can explain if that prompt alone exceeds the limit.
export function recentMessages(messages: Message[], mode: ChatMode) {
    const limits = messageLimits[mode];
    let start = messages.length;
    let total = 0;
    while (start > 0 && messages.length - start < MAX_MESSAGES) {
        const length = messages[start - 1].content.length;
        total += length;
        if (length > limits.perMessage || total > limits.total) break;
        start--;
    }
    while (messages[start]?.role === 'assistant') start++;
    return messages.slice(Math.min(start, messages.length - 1));
}
