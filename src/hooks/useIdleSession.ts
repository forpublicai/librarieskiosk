import { useCallback, useEffect, useEffectEvent, useState } from 'react';
import { idleFor, idleStatus, IDLE_END_MS, IDLE_WARN_MS, LAST_ACTIVITY_KEY, recordActivity } from '@/lib/idleSession';

const ACTIVITY_EVENTS = ['mousedown', 'mousemove', 'keydown', 'touchstart', 'scroll'];

interface IdleSessionOptions {
    /** This tab saw real activity. */
    onActivity: () => void;
    /** Nobody used any tab for IDLE_END_MS. Called once per session. */
    onEnd: () => void;
}

/**
 * Runs the shared idle clock while there is a token.
 * `secondsLeft` is null until the warning is due. Once it is, stray movement
 * no longer counts: only `keepGoing` does. It returns false if it came too late.
 */
export function useIdleSession(token: string | null, { onActivity, onEnd }: IdleSessionOptions) {
    const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
    const activity = useEffectEvent(onActivity);
    const end = useEffectEvent(onEnd);

    useEffect(() => {
        if (!token) return;
        let timer: number | undefined;
        let ended = false;

        // Timers run late in hidden tabs and after sleep, so each check reads the real time.
        const check = () => {
            if (ended) return;
            window.clearTimeout(timer);
            const status = idleStatus(idleFor(localStorage));
            if (status.phase === 'ended') {
                ended = true;
                setSecondsLeft(0);
                end();
            } else if (status.phase === 'warning') {
                setSecondsLeft(status.secondsLeft);
                timer = window.setTimeout(check, 1000);
            } else {
                setSecondsLeft(null);
                timer = window.setTimeout(check, status.warnInMs);
            }
        };
        const onUse = () => {
            const idle = idleFor(localStorage);
            if (idle >= IDLE_WARN_MS) {
                check();
                return;
            }
            activity();
            // mousemove fires many times a second; one write a second is enough.
            if (idle >= 1000) recordActivity(localStorage);
        };
        const onStorage = (event: StorageEvent) => {
            if (event.key === LAST_ACTIVITY_KEY) check();
        };

        // Opening or reloading a page is activity, unless the session already ran out.
        if (idleFor(localStorage) < IDLE_END_MS) {
            recordActivity(localStorage);
            activity();
        }
        check();

        ACTIVITY_EVENTS.forEach((name) => window.addEventListener(name, onUse));
        window.addEventListener('storage', onStorage);
        window.addEventListener('pageshow', check);
        document.addEventListener('visibilitychange', check);
        return () => {
            window.clearTimeout(timer);
            ACTIVITY_EVENTS.forEach((name) => window.removeEventListener(name, onUse));
            window.removeEventListener('storage', onStorage);
            window.removeEventListener('pageshow', check);
            document.removeEventListener('visibilitychange', check);
            setSecondsLeft(null);
        };
    }, [token]);

    const keepGoing = useCallback(() => {
        if (idleFor(localStorage) >= IDLE_END_MS) return false;
        recordActivity(localStorage);
        setSecondsLeft(null);
        return true;
    }, []);

    return { secondsLeft, keepGoing };
}
