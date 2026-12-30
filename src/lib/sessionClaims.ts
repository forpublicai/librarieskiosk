/**
 * Read how a session was started from its token, in the browser. For display
 * and timers only: the server verifies the token on every request.
 */
export function readSessionClaims(token: string | null): { home: boolean; remembered: boolean } {
    try {
        const body = token!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        const claims = JSON.parse(atob(body));
        return { home: claims.home === true, remembered: claims.remembered === true };
    } catch {
        return { home: false, remembered: false };
    }
}
