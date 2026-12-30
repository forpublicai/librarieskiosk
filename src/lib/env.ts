import 'server-only';

/**
 * Centralized environment variable access for Cloudflare R2 persistence.
 *
 * Reads are lazy: the first call validates and caches the config. If any
 * required variable is missing when `getR2Env()` is first called, this throws
 * a clear R2ConfigError naming the missing key.
 *
 * The feature flag `USE_R2_PERSISTENCE` is checked separately via
 * `isR2Enabled()` so routes can gate R2 code paths without forcing config
 * validation when the flag is off.
 */

export class R2ConfigError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'R2ConfigError';
    }
}

export class DownloadProxyConfigError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'DownloadProxyConfigError';
    }
}

export interface R2Env {
    accountId: string;
    endpoint: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    signedUrlTtlSeconds: number;
    maxUploadBytes: number;
}

let cached: R2Env | null = null;

function readRequired(name: string): string {
    const value = process.env[name];
    if (!value) {
        throw new R2ConfigError(
            `R2 environment variable ${name} is not set. Add it to .env and restart the server.`
        );
    }
    return value;
}

function readNumber(name: string, fallback: number): number {
    const raw = process.env[name];
    if (!raw) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) {
        throw new R2ConfigError(`R2 env var ${name} must be a positive number; got "${raw}"`);
    }
    return n;
}

function normalizeHost(raw: string): string {
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed) return '';
    try {
        return new URL(trimmed).hostname.replace(/\.$/, '');
    } catch {
        return trimmed.replace(/\.$/, '');
    }
}

/**
 * Returns true if the `USE_R2_PERSISTENCE` flag is enabled.
 * Does NOT validate the rest of the R2 config — call `getR2Env()` for that.
 */
export function isR2Enabled(): boolean {
    const v = (process.env.USE_R2_PERSISTENCE || '').toLowerCase();
    return v === 'true' || v === '1' || v === 'yes';
}

/**
 * Validates and returns the R2 configuration. Throws R2ConfigError on first
 * call if any required variable is missing.
 */
export function getR2Env(): R2Env {
    if (cached) return cached;
    cached = {
        accountId: readRequired('R2_ACCOUNT_ID'),
        endpoint: readRequired('R2_ENDPOINT'),
        bucket: readRequired('R2_BUCKET'),
        accessKeyId: readRequired('R2_ACCESS_KEY_ID'),
        secretAccessKey: readRequired('R2_SECRET_ACCESS_KEY'),
        // 24 hours. Safe for private content — URLs are still bound to the
        // object and R2 credentials. Lowers refresh round-trips dramatically
        // for users who leave a kiosk tab open. Override via env for stricter
        // policies.
        signedUrlTtlSeconds: readNumber('R2_SIGNED_URL_TTL_SECONDS', 86400),
        maxUploadBytes: getMaxUploadBytes(),
    };
    return cached;
}

// Downloads from the provider also work without an R2 account.
export function getMaxUploadBytes(): number {
    return readNumber('R2_MAX_UPLOAD_BYTES', 100 * 1024 * 1024);
}

export function getDownloadProxyAllowedHosts(): Set<string> {
    const raw = process.env.DOWNLOAD_PROXY_ALLOWED_HOSTS;
    if (!raw) {
        throw new DownloadProxyConfigError(
            'DOWNLOAD_PROXY_ALLOWED_HOSTS is required for proxied downloads. Add a comma-separated list of provider/CDN hostnames to .env and restart the server.'
        );
    }

    const hosts = raw.split(',').map(normalizeHost).filter(Boolean);
    if (!hosts.length) {
        throw new DownloadProxyConfigError(
            'DOWNLOAD_PROXY_ALLOWED_HOSTS must include at least one hostname for proxied downloads.'
        );
    }

    return new Set(hosts);
}

/**
 * Reset the cache. For tests only.
 */
export function resetR2EnvCache(): void {
    cached = null;
}
