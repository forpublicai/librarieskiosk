'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import IdleWarning from '@/components/IdleWarning';
import { useIdleSession } from '@/hooks/useIdleSession';
import { clearAllGuestState } from '@/lib/guestSession';
import { guideTierKey, LEGACY_GUIDE_TIER_KEY } from '@/lib/guideConstants';
import { LAST_ACTIVITY_KEY, recordActivity } from '@/lib/idleSession';
import { readSessionClaims } from '@/lib/sessionClaims';
import { SESSION_STARTED_KEY } from '@/lib/survey';

interface User {
    id: string;
    username: string;
    role: 'SUPER_ADMIN' | 'ADMIN' | 'PATRON' | 'GUEST';
    status: 'PENDING' | 'APPROVED' | 'BANNED';
    credits: number;
    creditsRenewAt: string | null;
    library: string;
    /** Signed in with a library card, so there is no username or password. */
    cardholder?: boolean;
}

interface AuthContextType {
    user: User | null;
    token: string | null;
    acceptSession: (session: { token: string; user: User }) => void;
    login: (username: string, password: string) => Promise<void>;
    loginAsGuest: () => Promise<void>;
    logout: () => Promise<void>;
    refreshUser: () => Promise<void>;
    isLoading: boolean;
}

const AuthContext = createContext<AuthContextType | null>(null);

const TOKEN_KEY = 'kiosk_token';
const HEARTBEAT_INTERVAL_MS = 60 * 1000; // 1 minute

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [user, setUser] = useState<User | null>(null);
    const [token, setToken] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const router = useRouter();
    const hadActivityRef = useRef(false);

    /** Forget the session in this tab only. */
    const clearTab = useCallback(() => {
        setUser(null);
        setToken(null);
        clearAllGuestState();
        router.push('/');
    }, [router]);

    // Tabs share the token in localStorage, but each keeps its own copy in
    // React. When another tab signs out, or someone else signs in there, clear
    // this one too. pageshow covers a page restored by the Back button.
    useEffect(() => {
        if (!token) return;
        const syncSession = () => {
            if (localStorage.getItem(TOKEN_KEY) !== token) clearTab();
        };
        window.addEventListener('storage', syncSession);
        window.addEventListener('pageshow', syncSession);
        return () => {
            window.removeEventListener('storage', syncSession);
            window.removeEventListener('pageshow', syncSession);
        };
    }, [token, clearTab]);

    const logout = useCallback(async () => {
        // If guest user, clean up ephemeral session data. Fire-and-forget —
        // not user-facing, no race with subsequent login.
        if (user?.role === 'GUEST' && token) {
            fetch('/api/auth/cleanup', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token }),
            }).catch((e) => console.error('Cleanup failed:', e));
        }

        // Release the server-side ActiveSession slot. Must complete before the
        // next user can log in under a library at concurrent-session capacity,
        // otherwise the new login races against the stale row and 409s. Short
        // timeout so a hanging server doesn't trap the user on this screen.
        if (token) {
            const ac = new AbortController();
            const timer = setTimeout(() => ac.abort(), 3000);
            try {
                await fetch('/api/auth/logout', {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${token}` },
                    signal: ac.signal,
                });
            } catch {
                // Network error or timeout — still clear local state so the
                // user isn't stranded. The stale ActiveSession row will be
                // swept by the idle cutoff at the next login attempt.
            } finally {
                clearTimeout(timer);
            }
        }

        // Someone may have signed in again while this waited. Leave them alone.
        const current = localStorage.getItem(TOKEN_KEY);
        if (current && current !== token) return;
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(LAST_ACTIVITY_KEY);
        localStorage.removeItem(SESSION_STARTED_KEY);
        localStorage.removeItem(LEGACY_GUIDE_TIER_KEY);
        if (user?.role === 'GUEST') {
            localStorage.removeItem(guideTierKey(user, token));
        }
        clearTab();
    }, [user, token, clearTab]);

    const isPatron = user?.role === 'PATRON';
    const sendHeartbeat = useCallback(async () => {
        if (!token || !isPatron) return;
        hadActivityRef.current = false;
        try {
            const res = await fetch('/api/auth/heartbeat', {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}` },
            });
            if (res.status === 401) logout();
        } catch {
            // network hiccup — try again next interval
        }
    }, [token, isPatron, logout]);

    // No idle limit on a device the patron called their own.
    const idleToken = readSessionClaims(token).remembered ? null : token;
    const { secondsLeft, keepGoing } = useIdleSession(idleToken, {
        onActivity: () => { hadActivityRef.current = true; },
        onEnd: logout,
    });

    const handleKeepGoing = () => {
        // The server's own 10 minutes are nearly up too, so do not wait for the next tick.
        if (keepGoing()) sendHeartbeat();
    };

    // Server-side heartbeat — only pings when the user has interacted since
    // the last tick, so idle kiosks let their server session lapse.
    useEffect(() => {
        const timer = setInterval(() => {
            if (hadActivityRef.current) sendHeartbeat();
        }, HEARTBEAT_INTERVAL_MS);
        return () => clearInterval(timer);
    }, [sendHeartbeat]);

    // Restore session on mount
    useEffect(() => {
        const savedToken = localStorage.getItem(TOKEN_KEY);
        if (savedToken) {
            setToken(savedToken);
            fetchUser(savedToken).finally(() => setIsLoading(false));
        } else {
            setIsLoading(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const fetchUser = async (authToken: string) => {
        try {
            const res = await fetch('/api/auth/me', {
                headers: { Authorization: `Bearer ${authToken}` },
            });
            const data = res.ok ? await res.json() : null;
            // The session may have ended or changed while this was in flight, for example
            // when a chat reply finished after sign-out. Do not bring the old patron back.
            if (localStorage.getItem(TOKEN_KEY) !== authToken) return;
            if (data) {
                setUser(data.user);
            } else if (res.status < 500) {
                // 4xx — server says this token is definitively bad. Tear down.
                localStorage.removeItem(TOKEN_KEY);
                localStorage.removeItem(SESSION_STARTED_KEY);
                clearTab();
            }
            // 5xx — transient server issue; leave auth state alone so the
            // next mount can retry. Don't burn the ActiveSession row.
        } catch {
            // Network error or in-flight fetch aborted by a page refresh /
            // navigation. Don't tear down — that would clear localStorage and
            // try (and likely fail mid-flight) to DELETE the server session,
            // stranding the user behind LIBRARY_AT_CAPACITY on the next login.
        }
    };

    const acceptSession: AuthContextType['acceptSession'] = (session) => {
        // First, so no tab judges the new session by the last one's idle time.
        recordActivity(localStorage);
        localStorage.setItem(SESSION_STARTED_KEY, String(Date.now()));
        localStorage.setItem(TOKEN_KEY, session.token);
        setToken(session.token);
        setUser(session.user);
    };

    const login = async (username: string, password: string) => {
        const res = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password }),
        });

        if (!res.ok) {
            const data = await res.json();
            throw new Error(data.error || 'Login failed');
        }

        acceptSession(await res.json());
    };

    const refreshUser = async () => {
        if (token) {
            await fetchUser(token);
        }
    };

    const loginAsGuest = async () => {
        const res = await fetch('/api/auth/guest', {
            method: 'POST',
        });

        if (!res.ok) {
            const data = await res.json();
            throw new Error(data.error || 'Guest login failed');
        }

        acceptSession(await res.json());
    };

    return (
        <AuthContext.Provider value={{ user, token, acceptSession, login, loginAsGuest, logout, refreshUser, isLoading }}>
            {children}
            <IdleWarning secondsLeft={secondsLeft} onKeepGoing={handleKeepGoing} />
        </AuthContext.Provider>
    );
}

export function useAuth() {
    const ctx = useContext(AuthContext);
    if (!ctx) throw new Error('useAuth must be used within AuthProvider');
    return ctx;
}
