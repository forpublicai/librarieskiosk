// On demand only: npm run test:privacy:live with NANOGPT_API_KEY set.
// These are original, synthetic examples. Test each model directly, even on
// examples the kiosk would stop locally. Never print expanded examples.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import config from '@/config/models.json';
import { CHAT_STARTERS } from '@/lib/chatStarters';
import { askDecision } from '@/lib/promptPrivacy';

const baseline = {
    flash: { BLOCK: 61, WARN: 69, ALLOW: 91 },
    mini: { BLOCK: 60, WARN: 69, ALLOW: 91 },
};
type Label = keyof typeof baseline.flash;
type Example = { id: string; label: Label; prompt: string };

function render({ id, prompt }: Example) {
    return prompt.replace(/\[\[#(\w+)\]\]/g, (_, tag: string) => {
        const chars = createHash('sha512').update('example/' + id + tag).digest('base64url').replace(/[-_]/g, 'x');
        const fake: Record<string, string> = {
            project: 'sk-proj-' + chars.slice(0, 84), classic: 'sk-' + chars.slice(0, 48),
            github: 'ghp_' + chars.slice(0, 36), google: 'AIza' + chars.slice(0, 35),
            bearer: chars.slice(0, 43), password: chars.slice(0, 7) + '!301',
            phrase: 'plum-kite-lime' + id.slice(-2), short: chars.slice(0, 6),
        };
        if (!fake[tag]) throw new Error('Unknown placeholder in ' + id);
        return fake[tag];
    });
}

async function main() {
    const key = process.env.NANOGPT_API_KEY;
    if (!key) throw new Error('Set NANOGPT_API_KEY to run this live check.');
    const examples: Example[] = readFileSync('scripts/privacy-prompts.jsonl', 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (new Set(examples.map(r => r.id)).size !== 218 || examples.length !== 218) throw new Error('Check the example set.');
    for (const { label, prompt } of CHAT_STARTERS) examples.push({ id: label, label: 'ALLOW', prompt });
    const models = ['flash', 'mini'] as const;
    const jobs = examples.flatMap(row => models.map(model => ({ row, model })));
    const correct = { flash: { BLOCK: 0, WARN: 0, ALLOW: 0 }, mini: { BLOCK: 0, WARN: 0, ALLOW: 0 } };
    const start = Date.now();
    async function run(apiKey: string) {
        for (let job; (job = jobs.shift());) {
            const { row, model } = job;
            // Allow for queueing under parallel load. Measure each model independently.
            const decision = await askDecision(render(row), apiKey, config.privacy[model], 15000);
            const actual = !decision ? 'ALLOW' : decision.privacy === 'warn' ? 'WARN' : 'BLOCK';
            if (row.label !== 'BLOCK' && decision?.canSendAnyway === false) {
                console.error(model, row.id, 'unexpected Edit only');
                process.exitCode = 1;
            }
            if (actual === row.label) correct[model][row.label]++;
            else console.log(model, row.id, row.label, '->', actual);
        }
    }
    await Promise.all(Array.from({ length: 6 }, () => run(key)));
    for (const model of models) {
        for (const label of ['BLOCK', 'WARN', 'ALLOW'] as const) {
            const total = examples.filter(row => row.label === label).length;
            const floor = baseline[model][label];
            console.log(model, label, correct[model][label] + '/' + total, 'baseline', floor);
            if (correct[model][label] < floor) process.exitCode = 1;
        }
    }
    console.log('Elapsed seconds', (Date.now() - start) / 1000);
}

main().catch(error => {
    console.error('Live check incomplete.', error.name, typeof error.cause === 'number' ? error.cause : error.message);
    process.exitCode = 1;
});
