export const messageLimits = {
    chat: { perMessage: 16_000, total: 128_000, maxTokens: 16_384 },
    code: { perMessage: 32_000, total: 192_000, maxTokens: 24_576 },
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
        const { role, content } = messages[start - 1];
        total += content.length;
        if (total > limits.total || (role === 'user' && content.length > limits.perMessage)) break;
        start--;
    }
    while (messages[start]?.role === 'assistant') start++;
    return messages.slice(Math.min(start, messages.length - 1));
}
