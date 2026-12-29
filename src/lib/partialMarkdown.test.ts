import { describe, expect, it } from 'vitest';
import { settlePartialMarkdown as settle } from './partialMarkdown';

describe('settlePartialMarkdown', () => {
    it.each([
        ['Intro\n-', 'Intro\n'],
        ['Intro\n- **', 'Intro\n'],
        ['Intro\n##', 'Intro\n'],
        ['Intro\n1.', 'Intro\n'],
        ['a **bold', 'a **bold**'],
        ['a **bold *', 'a **bold**'],
        ['a **bold**', 'a **bold**'],
        ['**Note:** it is *very', '**Note:** it is *very*'],
        ['run `npm i', 'run `npm i`'],
        ['see [USAJOBS](https://www.usa', 'see '],
        ['Intro\n| Day | Task |', 'Intro'],
        ['Intro\n| Day | Task |\n|--', 'Intro'],
        ['| Day | Task |\n|---|---|\n', '| Day | Task |\n|---|---|\n'],
    ])('settles %j', (partial, settled) => {
        expect(settle(partial)).toBe(settled);
    });

    it.each([
        '5 * 3 = 15',
        'snake_case costs $5',
        '- one\n- two',
        '|x| is a size.\n\nNext',
        '```js\nconst a = "**[x](";',
        'see [USAJOBS](https://www.usajobs.gov) now',
    ])('leaves %j alone', text => {
        expect(settle(text)).toBe(text);
    });
});
