import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCardSystem, hashCard, normalizeCardNumber, normalizePin, parseCardSystem } from '.';
import { checkSip2Card, frame, patronMessage, readPatronReply, type Sip2System } from './sip2';

vi.mock('server-only', () => ({}));

const GOOD_STATUS = ' '.repeat(14);
const reply = (fields: string, status = GOOD_STATUS) =>
    `64${status}00020261230    120000${'0000'.repeat(6)}AOtown|${fields}`;

describe('SIP2 messages', () => {
    it('adds a checksum that brings the total to zero', () => {
        const message = frame('9300CNuser|COpass|', 0);
        const [, body, sum] = message.match(/^(.*AZ)([0-9A-F]{4})\r$/)!;
        const total = [...body].reduce((n, c) => n + c.charCodeAt(0), 0);
        expect((total + parseInt(sum, 16)) & 0xffff).toBe(0);
    });

    it('lays out the patron request by the fixed widths', () => {
        const system = { institution: 'town' } as Sip2System;
        const message = patronMessage(system, '21234', '9876', new Date('2026-12-30T13:28:05Z'));
        expect(message).toBe('63000' + '20261230   Z132805' + ' '.repeat(10) + 'AOtown|AA21234|AC|AD9876|');
    });

    it.each([
        ['a good card', reply('AA21234|AEReader, Sam|BLY|CQY|'), 'ok'],
        ['an unknown card', reply('AA21234|BLN|'), 'invalid'],
        ['a wrong PIN', reply('AA21234|BLY|CQN|'), 'invalid'],
        ['a server that never checked the PIN', reply('AA21234|BLY|'), 'unavailable'],
        ['a request to resend', '96', 'unavailable'],
        ['a lost card', reply('BLY|CQY|', '    Y         '), 'blocked'],
        ['a card with fines, by default', reply('BLY|CQY|', 'Y         Y   '), 'ok'],
    ])('reads %s', (_name, message, result) => {
        expect(readPatronReply(message, '21234', false).result).toBe(result);
    });

    it('refuses blocked cards when the library asks for that', () => {
        expect(readPatronReply(reply('BLY|CQY|', 'Y             '), '21234', true).result).toBe('blocked');
    });

    it('uses the real card number when a username was typed', () => {
        expect(readPatronReply(reply('AA21234|BLY|CQY|'), 'SAM', false)).toEqual({ result: 'ok', cardNumber: '21234' });
    });
});

describe('SIP2 connection', () => {
    const servers: net.Server[] = [];
    const errors = vi.spyOn(console, 'error');
    beforeEach(() => { errors.mockReset(); });
    afterEach(() => { servers.splice(0).forEach((server) => server.close()); });

    async function serve(answer: (message: string, socket: net.Socket) => void): Promise<Sip2System> {
        const server = net.createServer((socket) => {
            socket.on('error', () => {});
            socket.on('data', (data) => answer(data.toString(), socket));
        });
        servers.push(server);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address() as net.AddressInfo;
        return {
            type: 'sip2', host: '127.0.0.1', port, tls: false, institution: 'town',
            username: 'us', password: 'secret', refuseBlocked: false,
        };
    }

    it('logs in, then checks the card, even when the answer comes in pieces', async () => {
        const seen: string[] = [];
        const system = await serve((message, socket) => {
            seen.push(message.slice(0, 2));
            if (message.startsWith('93')) return void socket.write('941\r\n');
            const full = reply('AA21234|BLY|CQY|') + '\r\n';
            socket.write(full.slice(0, 70));
            setTimeout(() => socket.write(full.slice(70)), 20);
        });
        expect(await checkSip2Card(system, '21234', '9876')).toEqual({ result: 'ok', cardNumber: '21234' });
        expect(seen).toEqual(['93', '63']);
    });

    it.each([
        ['refuses our login', (_: string, socket: net.Socket) => { socket.write('940\r'); }],
        ['hangs up', (_: string, socket: net.Socket) => { socket.destroy(); }],
    ])('says unavailable when the server %s, and logs no card details', async (_name, answer) => {
        expect(await checkSip2Card(await serve(answer), '21234', '9876')).toEqual({ result: 'unavailable' });
        expect(errors).toHaveBeenCalledOnce();
        expect(errors.mock.calls.flat().join(' ')).not.toMatch(/21234|9876|secret/);
    });
});

describe('card settings and storage', () => {
    beforeEach(() => { vi.stubEnv('CARD_HASH_SECRET', 'key'); });
    afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

    it('encrypts by default', () => {
        expect(parseCardSystem('{"type":"sip2","host":"ils.example","port":6001}')).toMatchObject({
            tls: true, refuseBlocked: false, weeklyPatrons: 50,
        });
    });

    it('is off when unset or broken, and does not print the setting', () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(getCardSystem('Pottsboro, TX')).toBeNull();
        vi.stubEnv('CARD_SYSTEM_POTTSBORO_TX', '{"password":"hunter2"');
        expect(getCardSystem('Pottsboro, TX')).toBeNull();
        expect(errors.mock.calls.flat().join(' ')).not.toContain('hunter2');
        vi.stubEnv('CARD_SYSTEM_POTTSBORO_TX', '{"type":"test","cards":{}}');
        expect(getCardSystem('Pottsboro, TX')).not.toBeNull();
        vi.stubEnv('CARD_HASH_SECRET', '');
        expect(getCardSystem('Pottsboro, TX')).toBeNull();
    });

    it('cleans card numbers and refuses text that could change a SIP2 message', () => {
        expect(normalizeCardNumber(' 2 1234-567 ')).toBe('21234567');
        for (const bad of ['21|AAx', '12', '', null, 21234]) expect(normalizeCardNumber(bad)).toBeNull();
        expect(normalizePin('p@ss word')).toBe('p@ss word');
        for (const bad of ['1|BLY', '1\r99', '', undefined]) expect(normalizePin(bad)).toBeNull();
    });

    it('gives the same number at two libraries two different accounts', () => {
        expect(hashCard('Pottsboro, TX', '2-1234')).toBe(hashCard('Pottsboro, TX', '21234'));
        expect(hashCard('Pottsboro, TX', '21234')).not.toBe(hashCard('Salem City, UT', '21234'));
        expect(hashCard('Pottsboro, TX', '21234')).not.toContain('21234');
    });
});
