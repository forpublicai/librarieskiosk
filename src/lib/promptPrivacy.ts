import 'server-only';
import { NextResponse } from 'next/server';
import modelConfig from '@/config/models.json';

const { flash, mini, questions, editOnly } = modelConfig.privacy;
type Model = typeof flash;
type Notice = { privacy: 'secret' | 'number' | 'warn' | 'hold'; canSendAnyway: boolean };
const unavailable: Notice = { privacy: 'hold', canSendAnyway: true };
type Scores = { secret: number; number: number; private: number };

// Match recognizable formats, not assignments or SSN-shaped order numbers.
const keyPattern = /(?<![\w-])(?:sk-(?:(?:proj|svcacct|admin|ant|nano)-)?[a-zA-Z0-9_-]{20,}|(?:sk|rk)_(?:live|test)_[a-zA-Z0-9]{16,}|gh[pousr]_[a-zA-Z0-9]{20,}|github_pat_\w{30,}|AIza[\w-]{35}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[\w-]{16,}|Bearer[ \t]+[a-zA-Z0-9._~-]{20,})/g;

// 4-4-4-4 for common 16-digit cards, 4-6-5 for Amex. Never combine lines.
const cardLayout = /(?<!\d)(?:\d{4}([ -]?)\d{4}\1\d{4}\1\d{4}|3[47]\d{2}([ -]?)\d{6}\2\d{5})(?!\d)/g;

function luhn(number: string): boolean {
    let sum = 0;
    for (let i = 0; i < number.length; i++) {
        let n = Number(number[number.length - i - 1]);
        if (i % 2) n *= 2;
        sum += n > 9 ? n - 9 : n;
    }
    return sum % 10 === 0;
}

export function localDecision(text: string): 'allow' | 'secret' | 'number' {
    for (const [key] of text.matchAll(keyPattern)) {
        if (/\d/.test(key)) return 'secret';
    }
    for (const [run] of text.matchAll(cardLayout)) {
        const number = run.replace(/\D/g, '');
        const prefix = Number(number.slice(0, 4));
        const known = number.length === 15 || /^(?:4|5[1-5]|6011|64[4-9]|65)/.test(number)
            || (prefix >= 2221 && prefix <= 2720);
        if (known && luhn(number)) return 'number';
    }
    return 'allow';
}

export function decide(scores: Scores, model: Model): Notice | null {
    const privacy = scores.secret >= scores.number ? 'secret' : 'number';
    if (scores[privacy] >= model.block) return { privacy, canSendAnyway: scores[privacy] < editOnly };
    return scores.private >= model.warn ? { privacy: 'warn', canSendAnyway: true } : null;
}

// The live regression script uses the same request, parser and decision rule.
export async function askDecision(state: string, key: string, model: Model, timeoutMs = model === flash ? 1500 : 2500) {
    const response = await fetch('https://nano-gpt.com/api/v1/systemone', {
        method: 'POST',
        headers: {
            Authorization: 'Bearer ' + key,
            'Content-Type': 'application/json',
            'x-nanogpt-api-key-masking': 'off',
        },
        body: JSON.stringify({ model: model.model, state, questions }),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok || response.headers.get('x-nanogpt-api-key-masking') === 'on') {
        throw new Error('Decision request failed', { cause: response.status });
    }
    const data = await response.json().catch(() => null);
    const score = (name: keyof Scores): number => {
        const answer = data?.answers?.[name];
        const value = answer?.noul;
        if (answer?.type !== 'noul' || typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
            throw new Error('Missing decision', { cause: response.status });
        }
        return value;
    };
    const scores = { secret: score('secret'), number: score('number'), private: score('private') };
    return decide(scores, model);
}

async function checkPart(text: string, key: string): Promise<Notice | null> {
    for (const model of [flash, mini]) {
        try {
            return await askDecision(text, key, model);
        } catch (error) {
            // Provider errors can include the prompt. Zero means no HTTP response.
            const status = error instanceof Error && typeof error.cause === 'number' ? error.cause : 0;
            console.warn(model.model, status);
        }
    }
    return unavailable;
}

// At most 8,800 UTF-8 bytes per question. Leaves room in 32K even if
// billed three times. Overlap keeps identifiers intact across boundaries.
function* chunks(text: string) {
    const points = Array.from(text);
    for (let i = 0; i < points.length; i += 1944) {
        yield points.slice(i, i + 2200).join('');
        if (i + 2200 >= points.length) break;
    }
}

export async function checkText(fields: string[], key: string): Promise<Notice | null> {
    if (process.env.PROMPT_PRIVACY_CHECK === 'false') return null;
    // Check every field locally before sending even the first part off the server.
    for (const text of fields) {
        const local = localDecision(text);
        if (local !== 'allow') return { privacy: local, canSendAnyway: false };
    }
    if (!key) {
        console.warn(flash.model, 0);
        return unavailable;
    }
    const parts = fields.flatMap(text => [...chunks(text)]);
    const notices = await Promise.all(parts.map(text => checkPart(text, key)));
    return notices.find(n => n?.canSendAnyway === false)
        ?? notices.find(n => n?.privacy === 'secret' || n?.privacy === 'number')
        ?? notices.find(Boolean) ?? null;
}

export async function privacyResponse(request: Request, fields: string[], key: string) {
    if (request.headers.get('x-privacy-confirmed') === '1') return null;
    const notice = await checkText(fields, key);
    if (!notice) return null;
    return NextResponse.json(notice, { status: 422, headers: { 'Cache-Control': 'no-store' } });
}
