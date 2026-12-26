import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.hoisted(() => vi.fn());
const findMany = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ prisma: { surveyResponse: { create }, library: { findMany } } }));

import { POST } from './route';

const post = (body: string, cookie = '') =>
    POST(new NextRequest('https://example.test/api/survey', { method: 'POST', body, headers: { cookie } }));

describe('POST /api/survey', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        create.mockReset().mockResolvedValue({});
        findMany.mockReset().mockResolvedValue([{ name: 'Pottsboro, TX' }, { name: 'Salem City, UT' }]);
    });

    it('stores the answers with the time cut to the hour', async () => {
        vi.useFakeTimers({ now: new Date('2026-05-04T13:47:12.345Z') });
        const response = await post(JSON.stringify({ trigger: 'button', usedBefore: true, username: 'patron' }));
        vi.useRealTimers();
        expect(response.status).toBe(201);
        expect(await response.json()).toEqual({ ok: true });
        expect(create).toHaveBeenCalledExactlyOnceWith({
            data: { trigger: 'button', usedBefore: true, libraryName: null, submittedAt: new Date('2026-05-04T13:00:00.000Z') },
        });
    });

    it.each([
        ['the session library first', 'Salem City, UT', 'kiosk_library=pottsboro_tx', 'Salem City, UT'],
        ['the kiosk library when nobody was signed in', undefined, 'kiosk_library=pottsboro_tx', 'Pottsboro, TX'],
        ['the kiosk library for the legacy guest', 'Guest', 'kiosk_library=pottsboro_tx', 'Pottsboro, TX'],
        ['no library for an unknown name', 'Sam, room 4', 'kiosk_library=nowhere', null],
    ])('stores %s', async (_case, libraryName, cookie, stored) => {
        expect((await post(JSON.stringify({ trigger: 'exit', usedBefore: true, libraryName }), cookie)).status).toBe(201);
        expect(create.mock.calls[0][0].data.libraryName).toBe(stored);
    });

    it('rejects bad input without a write', async () => {
        expect((await post('{')).status).toBe(400);
        expect((await post('{"trigger":"button","usedBefore":"yes"}')).status).toBe(400);
        expect(create).not.toHaveBeenCalled();
    });

    it('reports a failed save without logging the answers', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        create.mockRejectedValue(new Error('create({ comment: "my private words" })'));
        const response = await post('{"trigger":"button","comment":"my private words"}');
        expect(response.status).toBe(500);
        expect(JSON.stringify([await response.json(), log.mock.calls])).not.toContain('private words');
    });
});
