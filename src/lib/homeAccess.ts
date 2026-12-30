import 'server-only';
import { SignJWT, jwtVerify } from 'jose';

/**
 * Home access: patrons use their library's AI tools away from the kiosk.
 *
 * The kiosk gate in `src/middleware.ts` still blocks everyone else. A home
 * sign-in earns a signed `home_access` cookie that opens the patron pages only:
 * never the guest account, account creation, the kiosk sign-in or the admin
 * pages. Runs in the edge runtime, so only Web Crypto via `jose`.
 */

export const HOME_ACCESS_COOKIE = 'home_access';
/** The library picked last time on this device. A convenience, never trusted for access. */
export const HOME_LIBRARY_COOKIE = 'home_library';

export const HOME_SESSION_MS = 8 * 60 * 60 * 1000; // matches the 8h session token
// We keep no card number or PIN, so a card can only be checked again by signing in again.
export const REMEMBERED_SESSION_MS = 14 * 24 * 60 * 60 * 1000;

const AUDIENCE = 'home_access';

/** Master switch. Each library also needs its own HOME_SIGNIN_<SLUG>. */
export function isHomeAccessEnabled(): boolean {
    return process.env.HOME_ACCESS_ENABLED === 'true';
}

// The prefix keeps this key apart from the one that signs session tokens.
function signingKey(): Uint8Array {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('JWT_SECRET env var is required');
    return new TextEncoder().encode(`home_access:v1:${secret}`);
}

export async function createHomeAccessCookieValue(expiresAt: Date): Promise<string> {
    return new SignJWT({})
        .setProtectedHeader({ alg: 'HS256' })
        .setAudience(AUDIENCE)
        .setIssuedAt()
        .setExpirationTime(expiresAt)
        .sign(signingKey());
}

export async function isValidHomeAccessCookie(value: string | undefined): Promise<boolean> {
    if (!value) return false;
    try {
        await jwtVerify(value, signingKey(), {
            algorithms: ['HS256'],
            audience: AUDIENCE,
            requiredClaims: ['exp'],
        });
        return true;
    } catch {
        return false;
    }
}

const PUBLIC_PATHS = ['/signin', '/api/auth/home'];
// The tab icon, which the sign-in page also loads.
const PUBLIC_FILES = ['/icon.png'];

// An allow list, so a new route stays kiosk-only until someone adds it here.
const PATRON_PATHS = [
    '/dashboard', '/chat', '/code', '/image', '/music', '/video',
    '/account', '/getting-started', '/resources', '/faqs',
    '/api/chat', '/api/code', '/api/image', '/api/music', '/api/video',
    '/api/conversations', '/api/media-sessions', '/api/credit-requests',
    '/api/account', '/api/guide', '/api/resources',
    '/api/auth/me', '/api/auth/heartbeat', '/api/auth/logout', '/api/auth/change-password',
];

const isUnder = (paths: string[], pathname: string) =>
    paths.some((path) => pathname === path || pathname.startsWith(`${path}/`));

export const isHomePublicPath = (pathname: string) => isUnder(PUBLIC_PATHS, pathname);
export const isHomePatronPath = (pathname: string) => isUnder(PATRON_PATHS, pathname);
export const isHomePublicFile = (pathname: string) => PUBLIC_FILES.includes(pathname);
