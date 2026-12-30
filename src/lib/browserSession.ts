export const TOKEN_KEY = 'kiosk_token';

export function clearBrowserSession(token: string | null) {
    sessionStorage.clear();

    // Another tab may already be using a new session.
    const current = localStorage.getItem(TOKEN_KEY);
    if (current && current !== token) return;
    for (const key of Object.keys(localStorage)) {
        if (key !== 'theme') localStorage.removeItem(key);
    }
}
