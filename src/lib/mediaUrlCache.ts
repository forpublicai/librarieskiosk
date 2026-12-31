import 'server-only';

import { getR2Env } from './env';
import { generateSignedGetUrl } from './storage';

// Patron media always uses expiring signatures, including on installations
// with a public bucket base URL. Refresh five minutes before expiry.
interface CacheEntry {
    url: string;
    expiresAtMs: number;
}

const memo = new Map<string, CacheEntry>();
const REFRESH_MARGIN_MS = 5 * 60 * 1000; // refresh 5 min before expiry

export interface MediaReadUrl {
    url: string;
    /** ISO timestamp when this URL stops being usable. */
    expiresAt: string;
    /** Kept for existing clients. */
    public: false;
}

export async function getMediaReadUrl(objectKey: string): Promise<MediaReadUrl> {
    const env = getR2Env();

    const now = Date.now();
    const cached = memo.get(objectKey);
    if (cached && cached.expiresAtMs - REFRESH_MARGIN_MS > now) {
        return {
            url: cached.url,
            expiresAt: new Date(cached.expiresAtMs).toISOString(),
            public: false,
        };
    }

    const url = await generateSignedGetUrl(objectKey);
    const expiresAtMs = now + env.signedUrlTtlSeconds * 1000;
    memo.set(objectKey, { url, expiresAtMs });

    // Opportunistic GC: if the map grows large, drop expired entries
    if (memo.size > 1000) {
        for (const [k, v] of memo) {
            if (v.expiresAtMs <= now) memo.delete(k);
        }
    }

    return {
        url,
        expiresAt: new Date(expiresAtMs).toISOString(),
        public: false,
    };
}

export function invalidateMediaReadUrl(objectKey: string): void {
    memo.delete(objectKey);
}

export function _resetMediaUrlCache(): void {
    memo.clear();
}
