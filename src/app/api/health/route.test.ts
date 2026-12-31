import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetR2EnvCache } from '@/lib/env';
import { GET } from './route';

const query = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ prisma: { $queryRaw: query } }));
vi.mock('server-only', () => ({}));

const healthy = { db: 'ok', nanogpt: 'ok', storage: 'disabled' };

async function expectHealth(status: number, checks: typeof healthy) {
    const response = await GET();
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ ok: status === 200, checks });
}

describe('GET /api/health', () => {
    beforeEach(() => {
        query.mockReset().mockResolvedValue([{ '?column?': 1 }]);
        for (const name of Object.keys(process.env)) {
            if (name.startsWith('NANOGPT_API_KEY_') || name.startsWith('R2_')) vi.stubEnv(name, undefined);
        }
        vi.stubEnv('NANOGPT_API_KEY', 'test-key');
        vi.stubEnv('USE_R2_PERSISTENCE', 'false');
    });

    afterEach(() => {
        resetR2EnvCache();
        vi.unstubAllEnvs();
        vi.useRealTimers();
    });

    it('returns only the check results and runs one constant query', async () => {
        await expectHealth(200, healthy);
        expect(query).toHaveBeenCalledExactlyOnceWith(['SELECT 1']);
    });

    it('accepts a library key without a generic key', async () => {
        vi.stubEnv('NANOGPT_API_KEY', undefined);
        vi.stubEnv('NANOGPT_API_KEY_POTTSBORO_TX', 'branch-key');
        await expectHealth(200, healthy);
    });

    it('reports a database failure without disclosing the exception', async () => {
        query.mockRejectedValue(new Error('SELECT 1 failed at postgres://user:password@private.example'));
        await expectHealth(503, { ...healthy, db: 'error' });
    });

    it('bounds the wait for an unresponsive database', async () => {
        vi.useFakeTimers();
        query.mockReturnValue(new Promise(() => {}));
        const pending = expectHealth(503, { ...healthy, db: 'error' });
        await vi.advanceTimersByTimeAsync(5000);
        await pending;
    });

    it('rejects blank keys and unusable library key names', async () => {
        vi.stubEnv('NANOGPT_API_KEY', '');
        vi.stubEnv('NANOGPT_API_KEY_PUBLIC_AI', '   ');
        vi.stubEnv('NANOGPT_API_KEY_', 'invalid');
        await expectHealth(503, { ...healthy, nanogpt: 'missing' });
    });

    it.each(['true', '1', 'YES'])('requires all R2 credentials with USE_R2_PERSISTENCE=%s', async flag => {
        vi.stubEnv('USE_R2_PERSISTENCE', flag);
        vi.stubEnv('R2_ACCOUNT_ID', 'account');
        vi.stubEnv('R2_ENDPOINT', 'https://storage.example');
        vi.stubEnv('R2_BUCKET', 'bucket');
        vi.stubEnv('R2_ACCESS_KEY_ID', 'key');
        await expectHealth(503, { ...healthy, storage: 'missing' });
        vi.stubEnv('R2_SECRET_ACCESS_KEY', 'secret');
        await expectHealth(200, { ...healthy, storage: 'ok' });
    });
});
