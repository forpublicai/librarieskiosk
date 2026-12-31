import 'server-only';
import { SignJWT, jwtVerify } from 'jose';
import type { NextRequest } from 'next/server';

export const KIOSK_ACCESS_COOKIE = 'kiosk_access';
export const KIOSK_ACCESS_MAX_AGE_SEC = 60 * 60 * 8;

const encoder = new TextEncoder();

// Keep the device key separate from patron JWTs and revoke cookies on token rotation.
function signingKey(accessToken: string): Uint8Array {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('JWT_SECRET env var is required');
    return encoder.encode(`kiosk_access:v2:${secret}:${accessToken}`);
}

export async function createKioskAccessCookieValue(
    accessToken: string,
    now: Date = new Date(),
    slug?: string,
): Promise<string> {
    const iat = Math.floor(now.getTime() / 1000);
    return new SignJWT({ slug })
        .setProtectedHeader({ alg: 'HS256' })
        .setAudience(KIOSK_ACCESS_COOKIE)
        .setIssuedAt(iat)
        .setExpirationTime(iat + KIOSK_ACCESS_MAX_AGE_SEC)
        .sign(signingKey(accessToken));
}

async function verifyCookie(value: string, key: Uint8Array, now: Date) {
    const { payload } = await jwtVerify(value, key, {
        algorithms: ['HS256'],
        audience: KIOSK_ACCESS_COOKIE,
        currentDate: now,
        requiredClaims: ['exp'],
    });
    return payload;
}

export async function isValidKioskAccessCookie(
    value: string | undefined,
    accessToken: string,
    now: Date = new Date()
): Promise<boolean> {
    if (!value) return false;
    try {
        await verifyCookie(value, signingKey(accessToken), now);
        return true;
    } catch {
        // Previously issued cookies can open the kiosk but never select a library.
        if (!accessToken) return false;
        const legacyKey = encoder.encode(`kiosk_access:v1:${accessToken}`);
        const legacy = await verifyCookie(value, legacyKey, now).catch(() => null);
        return legacy !== null && legacy.slug === undefined;
    }
}

export async function kioskSlug(cookies: Pick<NextRequest['cookies'], 'get'>): Promise<string | undefined> {
    const value = cookies.get(KIOSK_ACCESS_COOKIE)?.value;
    if (!value) return undefined;
    const key = signingKey(process.env.KIOSK_ACCESS_TOKEN || '');
    const payload = await verifyCookie(value, key, new Date()).catch(() => null);
    return typeof payload?.slug === 'string' ? payload.slug : undefined;
}

export function libraryTokens(): Map<string, string> {
    const tokens = new Map<string, string>();
    const raw = process.env.KIOSK_LIBRARY_TOKENS;
    if (!raw) return tokens;
    try {
        const entries = JSON.parse(raw);
        if (entries && typeof entries === 'object' && !Array.isArray(entries)) {
            for (const [slug, token] of Object.entries(entries)) {
                if (slug && typeof token === 'string' && token.trim()) tokens.set(slug, token);
            }
        }
    } catch {
        // Invalid optional configuration must not disable shared start URLs.
    }
    return tokens;
}

/** Constant-time string comparison (length is not hidden). */
export function timingSafeEqualString(a: string, b: string): boolean {
    const aBytes = encoder.encode(a);
    const bBytes = encoder.encode(b);
    if (aBytes.length !== bBytes.length) return false;
    let diff = 0;
    for (let i = 0; i < aBytes.length; i++) {
        diff |= aBytes[i] ^ bBytes[i];
    }
    return diff === 0;
}
