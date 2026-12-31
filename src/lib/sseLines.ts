/**
 * Incremental parser for the `data:` lines of a server-sent-events stream.
 *
 * Network chunks do not respect line boundaries, so a `data: {...}` line can
 * arrive split across two reads. `push` buffers the trailing partial line and
 * only returns payloads for complete lines; `flush` returns whatever is left
 * once the stream has ended.
 */
export function createSseDataParser() {
    let buffer = '';

    const extract = (lines: string[]): string[] => {
        const payloads: string[] = [];
        for (const raw of lines) {
            const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
            if (line.startsWith('data:')) payloads.push(line.slice(5).trimStart());
        }
        return payloads;
    };

    return {
        push(text: string): string[] {
            buffer += text;
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            return extract(lines);
        },
        flush(): string[] {
            const rest = buffer;
            buffer = '';
            return extract([rest]);
        },
    };
}

/** Both chat tools receive text deltas, sometimes split across reads. */
export async function readChatStream(response: Response, onContent: (text: string) => void) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('No stream reader');
    const parser = createSseDataParser();
    const decoder = new TextDecoder();
    while (true) {
        const { done, value } = await reader.read();
        const lines = parser.push(decoder.decode(value, { stream: !done }));
        if (done) lines.push(...parser.flush());
        for (const data of lines) {
            if (data.trim() === '[DONE]') return;
            try {
                const event = JSON.parse(data);
                const content = event.choices?.[0]?.delta?.content;
                if (typeof content === 'string') onContent(content);
            } catch { /* Ignore non-JSON events. */ }
        }
        if (done) return;
    }
}
