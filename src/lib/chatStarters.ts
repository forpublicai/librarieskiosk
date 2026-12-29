import guide from '@/config/guide/chat.json';

/** Learning guide tasks to offer on an empty Chat: those with a short `starter` label. */
export const CHAT_STARTERS = guide.useCases.flatMap(({ starter, gettingStarted }) =>
    starter && gettingStarted
        ? [{
            label: starter,
            prompt: gettingStarted.examplePrompt,
            // Each task lists its privacy caution first.
            caution: gettingStarted.cautions[0],
        }]
        : []);

export type ChatStarter = (typeof CHAT_STARTERS)[number];
