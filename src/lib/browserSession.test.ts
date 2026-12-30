import { afterEach, expect, it, vi } from 'vitest';
import { clearBrowserSession, TOKEN_KEY } from './browserSession';

class StorageStub {
    [key: string]: unknown;
    getItem(key: string) { return this[key] ?? null; }
    removeItem(key: string) { delete this[key]; }
    clear() { for (const key of Object.keys(this)) this.removeItem(key); }
}

afterEach(() => vi.unstubAllGlobals());

it.each(['current', 'replacement'])('clears tab data when the shared token is %s', token => {
    const entries = { [TOKEN_KEY]: token, theme: 'dark', cm_patron_chat: 'true', guide_tier_user: '2' };
    vi.stubGlobal('localStorage', Object.assign(new StorageStub(), entries));
    vi.stubGlobal('sessionStorage', Object.assign(new StorageStub(), { kiosk_guest_chat: 'text', media: 'url' }));

    clearBrowserSession('current');

    expect(Object.keys(sessionStorage)).toEqual([]);
    expect({ ...localStorage }).toEqual(token === 'current' ? { theme: 'dark' } : entries);
});
