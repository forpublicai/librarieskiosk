import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createKioskAccessCookieValue } from '@/lib/kioskAccess';
import { withSurveyLibrary } from '@/lib/surveyLibrary';

vi.mock('server-only', () => ({}));
const create = vi.hoisted(() => vi.fn());
const findMany = vi.hoisted(() => vi.fn());
const findUnique = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ prisma: { surveyResponse: { create }, library: { findUnique, findMany } } }));

import { POST } from './route';

const post = (body: string, cookie = '') =>
    POST(new NextRequest('https://example.test/api/survey', { method: 'POST', body, headers: { cookie } }));

describe('POST /api/survey', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        create.mockReset().mockResolvedValue({});
        vi.stubEnv('JWT_SECRET', 'survey-test-only');
        vi.stubEnv('KIOSK_ACCESS_TOKEN', '');
        findMany.mockResolvedValue([{ name: 'Pottsboro, TX' }, { name: 'Salem City, UT' }]);
        findUnique.mockReset().mockImplementation(({ where }) =>
            ['Pottsboro, TX', 'Salem City, UT'].includes(where.name) ? where : null
        );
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
        ['the session library first', 'Salem City, UT', 'Salem City, UT', 'Salem City, UT'],
        ['the kiosk library when nobody was signed in', undefined, 'Salem City, UT', 'Pottsboro, TX'],
        ['the kiosk library for the legacy guest', 'Guest', 'Guest', 'Pottsboro, TX'],
        ['the kiosk library for a mismatched name', 'Salem City, UT', 'Pottsboro, TX', 'Pottsboro, TX'],
    ])('stores %s', async (_case, libraryName, visit, stored) => {
        const response = await withSurveyLibrary(new NextResponse(), 'Pottsboro, TX', 'kiosk');
        await withSurveyLibrary(response, visit);
        const cookie = response.cookies.getAll().map(c => c.name + '=' + c.value).join('; ');
        expect((await post(JSON.stringify({ trigger: 'exit', usedBefore: true, libraryName }), cookie)).status).toBe(201);
        expect(create.mock.calls[0][0].data.libraryName).toBe(stored);
    });

    it.each([
        ['the signed visit first', 'Salem City, UT', 'pottsboro_tx', 'Salem City, UT'],
        ['the signed kiosk without a visit', undefined, 'pottsboro_tx', 'Pottsboro, TX'],
        ['the signed kiosk for the legacy guest', 'Guest', 'pottsboro_tx', 'Pottsboro, TX'],
        ['no library for an unknown name', 'Sam, room 4', 'nowhere', null],
        ['no previous kiosk after a bare start', undefined, undefined, null],
    ])('stores %s with a signed access cookie', async (_case, libraryName, slug, stored) => {
        const response = await withSurveyLibrary(new NextResponse(), 'Salem City, UT', 'kiosk');
        await withSurveyLibrary(response, 'Salem City, UT');
        response.cookies.set('kiosk_access', await createKioskAccessCookieValue('', new Date(), slug));
        response.cookies.set('kiosk_library', 'salem_city_ut');
        const cookie = response.cookies.getAll().map(c => c.name + '=' + c.value).join('; ');
        expect((await post(JSON.stringify({ trigger: 'exit', usedBefore: true, libraryName }), cookie)).status).toBe(201);
        expect(create.mock.calls[0][0].data.libraryName).toBe(stored);
    });

    it('ignores unsigned names and invalid cookies', async () => {
        await post(JSON.stringify({ trigger: 'button', usedBefore: true, libraryName: 'Salem City, UT' }),
            'kiosk_library=pottsboro_tx; survey_kiosk=invalid');
        expect(create.mock.calls[0][0].data.libraryName).toBeNull();
    });

    it('limits bursts but allows submissions after a minute', async () => {
        vi.useFakeTimers();
        try {
            const submit = () => POST(new NextRequest('https://example.test/api/survey', {
                method: 'POST', headers: { 'x-vercel-forwarded-for': '192.0.2.1' },
                body: JSON.stringify({ trigger: 'button', usedBefore: true }),
            }));
            for (let i = 0; i < 20; i++) expect((await submit()).status).toBe(201);
            expect((await submit()).status).toBe(429);
            expect(create).toHaveBeenCalledTimes(20);
            vi.advanceTimersByTime(60_000);
            expect((await submit()).status).toBe(201);
        } finally {
            vi.useRealTimers();
        }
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
