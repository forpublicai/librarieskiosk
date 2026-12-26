import type { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ prisma: { surveyResponse: { create } } }));

import { POST } from './route';

const post = (body: string) => POST(new Request('https://example.test/api/survey', { method: 'POST', body }) as NextRequest);

describe('POST /api/survey', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        create.mockReset().mockResolvedValue({});
    });

    it('stores the answers with the time cut to the hour', async () => {
        vi.useFakeTimers({ now: new Date('2026-05-04T13:47:12.345Z') });
        const response = await post(JSON.stringify({ trigger: 'button', usedBefore: true, username: 'patron' }));
        vi.useRealTimers();
        expect(response.status).toBe(201);
        expect(await response.json()).toEqual({ ok: true });
        expect(create).toHaveBeenCalledExactlyOnceWith({
            data: { trigger: 'button', usedBefore: true, submittedAt: new Date('2026-05-04T13:00:00.000Z') },
        });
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
