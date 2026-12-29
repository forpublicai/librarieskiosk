import { beforeEach, describe, expect, it } from 'vitest';
import { IDLE_END_MS, IDLE_WARN_MS, idleFor, idleStatus, LAST_ACTIVITY_KEY, recordActivity } from './idleSession';

const START = Date.UTC(2026, 0, 5, 15);
const MINUTE = 60_000;

// Tabs of one browser see the same localStorage, so one Map stands in for all of them.
let storage: Storage;
beforeEach(() => {
    const items = new Map<string, string>();
    storage = {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => { items.set(key, value); },
    } as Storage;
});

describe('idle session', () => {
    it('warns at 9 minutes and ends at 10', () => {
        expect(IDLE_WARN_MS).toBe(9 * MINUTE);
        expect(IDLE_END_MS).toBe(10 * MINUTE);
        expect(idleStatus(0)).toEqual({ phase: 'active', warnInMs: 9 * MINUTE });
        expect(idleStatus(9 * MINUTE - 1)).toEqual({ phase: 'active', warnInMs: 1 });
        expect(idleStatus(9 * MINUTE)).toEqual({ phase: 'warning', secondsLeft: 60 });
        expect(idleStatus(10 * MINUTE - 1)).toEqual({ phase: 'warning', secondsLeft: 1 });
        expect(idleStatus(10 * MINUTE)).toEqual({ phase: 'ended' });
    });

    it('measures idle time from the latest activity in any tab', () => {
        recordActivity(storage, START);
        recordActivity(storage, START + 8 * MINUTE);
        expect(idleFor(storage, START + 11 * MINUTE)).toBe(3 * MINUTE);
        expect(idleFor(storage, START + 18 * MINUTE)).toBe(10 * MINUTE);
    });

    it('does not end a session that has no usable record yet', () => {
        expect(idleFor(storage, START)).toBe(0);
        storage.setItem(LAST_ACTIVITY_KEY, 'broken');
        expect(idleFor(storage, START)).toBe(0);
    });
});
