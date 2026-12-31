import 'server-only';
import { prisma } from '@/lib/db';
import { getR2Env } from '@/lib/env';
import { normalizeSlug } from '@/lib/library';
import { getGenericNanogptKey } from '@/lib/nanogpt';

async function checkDatabase() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            prisma.$queryRaw`SELECT 1`,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('Database timeout')), 4000);
            }),
        ]);
        return 'ok';
    } catch {
        return 'error';
    } finally {
        clearTimeout(timer);
    }
}

function hasNanogptKey() {
    if (getGenericNanogptKey().trim()) return true;
    const prefix = 'NANOGPT_API_KEY_';
    return Object.keys(process.env).some(name => {
        if (!name.startsWith(prefix)) return false;
        const slug = name.slice(prefix.length);
        return slug && normalizeSlug(slug) === slug && process.env[name]?.trim();
    });
}

function checkStorage() {
    if (process.env.USE_R2_PERSISTENCE !== 'true') return 'disabled';
    try {
        const { accountId, endpoint, bucket, accessKeyId, secretAccessKey } = getR2Env();
        return [accountId, endpoint, bucket, accessKeyId, secretAccessKey].every(value => value.trim())
            ? 'ok' : 'missing';
    } catch {
        return 'missing';
    }
}

export async function checkHealth() {
    const db = await checkDatabase();
    const nanogpt = hasNanogptKey() ? 'ok' : 'missing';
    const storage = checkStorage();
    const ok = db === 'ok' && nanogpt === 'ok' && storage !== 'missing';
    return { ok, checks: { db, nanogpt, storage } };
}
