import 'server-only';
import net from 'node:net';
import tls from 'node:tls';

/**
 * A minimal SIP2 client: one patron check per connection. SIP2 is the protocol
 * library systems use to let outside services ask "is this card and PIN good?"
 * We read the validity flags and discard the rest, which includes the patron's
 * name, address and loans.
 */

export interface Sip2System {
    type: 'sip2';
    host: string;
    port: number;
    /** Off only for a private link such as a VPN. SIP2 itself sends the PIN as plain text. */
    tls: boolean;
    institution: string;
    username?: string;
    password?: string;
    location?: string;
    /** Also refuse cards the library has blocked from borrowing, for example over fines. */
    refuseBlocked: boolean;
}

export type CardCheck =
    | { result: 'ok'; cardNumber: string }
    | { result: 'invalid' }
    | { result: 'blocked' }
    | { result: 'unavailable' };

const TIMEOUT_MS = 8000;
const MAX_REPLY_BYTES = 64 * 1024;
// 64 + patron status (14) + language (3) + date (18) + six 4-digit counts.
const PATRON_REPLY_FIXED_LENGTH = 2 + 14 + 3 + 18 + 24;
const CHARGE_DENIED = 0;
const CARD_REPORTED_LOST = 4;

/** `YYYYMMDDZZZZHHMMSS`. Four blanks mean local time; `Z` in the last means UTC. */
function sipDate(now: Date): string {
    const iso = now.toISOString().replace(/[-:T]/g, '');
    return `${iso.slice(0, 8)}   Z${iso.slice(8, 14)}`;
}

/** Adds the sequence number, checksum and line end. */
export function frame(message: string, sequence: number): string {
    const body = `${message}AY${sequence}AZ`;
    const sum = Buffer.from(body, 'utf8').reduce((total, byte) => total + byte, 0);
    return `${body}${(-sum & 0xffff).toString(16).toUpperCase().padStart(4, '0')}\r`;
}

export function loginMessage(system: Sip2System): string {
    return `9300CN${system.username}|CO${system.password ?? ''}|CP${system.location ?? ''}|`;
}

export function patronMessage(system: Sip2System, cardNumber: string, pin: string, now = new Date()): string {
    const noSummary = ' '.repeat(10);
    return `63000${sipDate(now)}${noSummary}AO${system.institution}|AA${cardNumber}|AC|AD${pin}|`;
}

/** Decide from a patron information reply (64). Anything unclear is not a yes. */
export function readPatronReply(reply: string, typedNumber: string, refuseBlocked: boolean): CardCheck {
    if (!reply.startsWith('64') || reply.length < PATRON_REPLY_FIXED_LENGTH) return { result: 'unavailable' };

    const status = reply.slice(2, 16);
    const fields = new Map<string, string>();
    for (const field of reply.slice(PATRON_REPLY_FIXED_LENGTH).split('|')) {
        const code = field.slice(0, 2);
        if (!fields.has(code)) fields.set(code, field.slice(2));
    }

    if (fields.get('BL') === 'N' || fields.get('CQ') === 'N') return { result: 'invalid' };
    // A server that leaves out either flag has not told us the PIN was right.
    if (fields.get('BL') !== 'Y' || fields.get('CQ') !== 'Y') return { result: 'unavailable' };
    if (status[CARD_REPORTED_LOST] === 'Y') return { result: 'blocked' };
    if (refuseBlocked && status[CHARGE_DENIED] === 'Y') return { result: 'blocked' };
    // Some systems accept a username too, and answer with the real card number.
    return { result: 'ok', cardNumber: fields.get('AA')?.trim() || typedNumber };
}

/** Sends each message and waits for its one-line answer before the next. */
async function exchange<T>(
    system: Sip2System,
    talk: (ask: (message: string) => Promise<string>) => Promise<T>
): Promise<T> {
    const { host, port } = system;
    const socket = system.tls ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    socket.setEncoding('utf8');

    let buffer = '';
    let waiting: { resolve: (line: string) => void; reject: (error: Error) => void } | undefined;
    let failure: Error | undefined;

    const fail = (error: Error) => {
        failure ??= error;
        waiting?.reject(failure);
        waiting = undefined;
        socket.destroy();
    };
    const deliver = () => {
        buffer = buffer.replace(/^[\r\n]+/, '');
        const end = buffer.search(/[\r\n]/);
        if (end < 0 || !waiting) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end);
        waiting.resolve(line);
        waiting = undefined;
    };
    const timer = setTimeout(() => fail(new Error('SIP2 timed out')), TIMEOUT_MS);
    socket.on('data', (chunk: string) => {
        buffer += chunk;
        if (buffer.length > MAX_REPLY_BYTES) fail(new Error('SIP2 reply too long'));
        else deliver();
    });
    socket.on('error', fail);
    socket.on('close', () => fail(new Error('SIP2 connection closed')));

    let sequence = 0;
    const ask = (message: string) => new Promise<string>((resolve, reject) => {
        if (failure) return reject(failure);
        waiting = { resolve, reject };
        socket.write(frame(message, sequence++ % 10));
    });

    try {
        return await talk(ask);
    } finally {
        clearTimeout(timer);
        socket.destroy();
    }
}

export async function checkSip2Card(system: Sip2System, cardNumber: string, pin: string): Promise<CardCheck> {
    try {
        return await exchange(system, async (ask) => {
            if (system.username) {
                const login = await ask(loginMessage(system));
                if (!login.startsWith('941')) throw new Error('SIP2 login refused');
            }
            const reply = await ask(patronMessage(system, cardNumber, pin));
            return readPatronReply(reply, cardNumber, system.refuseBlocked);
        });
    } catch (error) {
        // Only the reason. Never log the message: it holds the card number and PIN.
        console.error(`[library card] ${system.host}:`, error instanceof Error ? error.message : 'failed');
        return { result: 'unavailable' };
    }
}
