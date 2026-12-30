import 'server-only';
import { createHmac } from 'node:crypto';
import { libraryNameToSlug, libraryNameToUrlSlug } from '@/lib/library';
import { timingSafeEqualString } from '@/lib/kioskAccess';
import { checkSip2Card, type CardCheck, type Sip2System } from './sip2';

/** A fixed list of made-up cards, for previews and training. Not for real patrons. */
interface TestSystem {
    type: 'test';
    cards: Record<string, string>;
}

/** How one library checks a card, plus the limit that keeps its AI bill known. */
export type CardSystem = (Sip2System | TestSystem) & {
    /** How many different cardholders can use the tools in one week. */
    weeklyPatrons: number;
};

const DEFAULT_WEEKLY_PATRONS = 50;
const text = (value: unknown) => (typeof value === 'string' ? value : '');
// "|" separates SIP2 fields and a line end closes a message, so neither may be sent.
const isSafeField = (value: string) => !/[|\u0000-\u001f\u007f]/.test(value);

export function parseCardSystem(json: string): CardSystem {
    const raw = JSON.parse(json);
    const weeklyPatrons = raw.weeklyPatrons ?? DEFAULT_WEEKLY_PATRONS;
    if (!Number.isInteger(weeklyPatrons) || weeklyPatrons < 1) throw new Error('weeklyPatrons must be a whole number');

    if (raw.type === 'test') {
        if (!raw.cards || typeof raw.cards !== 'object') throw new Error('cards is required');
        return { type: 'test', cards: raw.cards, weeklyPatrons };
    }
    if (raw.type !== 'sip2') throw new Error('type must be "sip2" or "test"');
    if (!text(raw.host)) throw new Error('host is required');
    if (!Number.isInteger(raw.port) || raw.port < 1 || raw.port > 65535) throw new Error('port is required');
    const { username, password, location } = raw;
    const institution = text(raw.institution);
    if (![institution, text(username), text(password), text(location)].every(isSafeField)) {
        throw new Error('SIP2 settings cannot contain "|" or line breaks');
    }
    return {
        type: 'sip2',
        host: raw.host,
        port: raw.port,
        tls: raw.tls !== false,
        institution,
        username: text(username) || undefined,
        password: text(password) || undefined,
        location: text(location) || undefined,
        refuseBlocked: raw.refuseBlocked === true,
        weeklyPatrons,
    };
}

/** Reads CARD_SYSTEM_<SLUG>. Null when card sign-in is not set up, or set up wrongly. */
export function getCardSystem(libraryName: string): CardSystem | null {
    const key = `CARD_SYSTEM_${libraryNameToSlug(libraryName)}`;
    const json = process.env[key];
    if (!json) return null;
    if (!process.env.CARD_HASH_SECRET) {
        console.error('[library card] CARD_HASH_SECRET is not set, so card sign-in is off');
        return null;
    }
    try {
        return parseCardSystem(json);
    } catch (error) {
        // A JSON error can quote the setting, which holds a password. Do not print it.
        const reason = error instanceof SyntaxError ? 'not valid JSON' : (error as Error).message;
        console.error(`[library card] ${key}: ${reason}`);
        return null;
    }
}

/** Drop the spaces and dashes printed on cards. Null if it cannot be a card number. */
export function normalizeCardNumber(value: unknown): string | null {
    const number = text(value).replace(/[\s-]/g, '').toUpperCase();
    return /^[A-Z0-9]{4,32}$/.test(number) ? number : null;
}

export function normalizePin(value: unknown): string | null {
    const pin = text(value);
    return pin.length >= 1 && pin.length <= 64 && isSafeField(pin) ? pin : null;
}

export async function checkCard(system: CardSystem, cardNumber: string, pin: string): Promise<CardCheck> {
    if (system.type === 'sip2') return checkSip2Card(system, cardNumber, pin);
    const expected = Object.hasOwn(system.cards, cardNumber) ? String(system.cards[cardNumber]) : null;
    return expected !== null && timingSafeEqualString(expected, pin)
        ? { result: 'ok', cardNumber }
        : { result: 'invalid' };
}

/**
 * The only trace of a card we store. Keyed, because card numbers are short and
 * a plain hash could be reversed by trying them all. Changing CARD_HASH_SECRET
 * gives every cardholder a new, empty account.
 */
export function hashCard(libraryName: string, cardNumber: string): string {
    const secret = process.env.CARD_HASH_SECRET;
    if (!secret) throw new Error('CARD_HASH_SECRET is not set');
    const card = cardNumber.replace(/[\s-]/g, '').toUpperCase();
    return createHmac('sha256', secret).update(`${libraryNameToUrlSlug(libraryName)}:${card}`).digest('hex');
}
