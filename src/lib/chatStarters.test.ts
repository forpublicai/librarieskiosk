import { expect, it } from 'vitest';
import guide from '@/config/guide/chat.json';
import { CHAT_STARTERS } from './chatStarters';

it('offers three guide tasks, each with its own example and privacy caution', () => {
    expect(CHAT_STARTERS.map(({ label }) => label)).toEqual([
        'Write a resume', 'Write an email or letter', 'Understand a document',
    ]);
    for (const { label, prompt, caution } of CHAT_STARTERS) {
        const task = guide.useCases.find(({ starter }) => starter === label)!;
        expect(prompt).toBe(task.gettingStarted!.examplePrompt);
        expect(caution, label).toMatch(/address/);
        expect(caution, label).toMatch(/^(Do not type|Remove or replace)/);
    }
});
