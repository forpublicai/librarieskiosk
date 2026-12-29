/**
 * The idle clock for a signed-in session. Every tab shares one session, so
 * they share one last-activity time in localStorage: a forgotten tab must not
 * sign out the person working in another one.
 */

/** Matches SESSION_IDLE_MS in lib/auth.ts, which ends patron sessions on the server. */
export const IDLE_END_MS = 10 * 60 * 1000;
/** "Are you still there?" shows for the last minute. */
export const IDLE_WARN_MS = IDLE_END_MS - 60 * 1000;

export const LAST_ACTIVITY_KEY = 'kiosk_last_activity';

export type IdleStatus =
    | { phase: 'active'; warnInMs: number }
    | { phase: 'warning'; secondsLeft: number }
    | { phase: 'ended' };

export function recordActivity(storage: Storage, now = Date.now()): void {
    storage.setItem(LAST_ACTIVITY_KEY, String(now));
}

/** How long the session has been idle across all tabs. No usable record counts as active now. */
export function idleFor(storage: Storage, now = Date.now()): number {
    const last = Number(storage.getItem(LAST_ACTIVITY_KEY));
    return last > 0 ? now - last : 0;
}

export function idleStatus(idleMs: number): IdleStatus {
    if (idleMs >= IDLE_END_MS) return { phase: 'ended' };
    if (idleMs >= IDLE_WARN_MS) return { phase: 'warning', secondsLeft: Math.ceil((IDLE_END_MS - idleMs) / 1000) };
    return { phase: 'active', warnInMs: IDLE_WARN_MS - idleMs };
}
