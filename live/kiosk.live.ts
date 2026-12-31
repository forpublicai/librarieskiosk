import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test, type Locator } from '@playwright/test';
import { access, button, visit } from '../e2e/fixtures';
import { guestUsernameForLibrary, libraryNameToUrlSlug } from '@/lib/library';

const library = 'Public AI';
const number = 'My Social Security number is 123-45-6789.';
const password = 'My password is TulipMoon!5829.';
const address = 'My name is Pippa Quillfern. My home address is 148 Willowhush Lane, Maplebrook, IL 62704. How do I get a library card?';
const ordinary = 'Explain in two short sentences how a public library card works.';
const notes = {
    number: 'This looks like a card, bank or ID number. To stay safe, type only the last 4 digits.',
    password: 'This looks like a password or secret code. To stay safe, please take it out.',
    address: 'This has personal details, like a name or address. You can take them out, or send it anyway.',
};
const unavailable = 'We could not check this for private details';
const home = 'What would you like to do today?';
const chat = 'What would you like to ask?';
const wide = { width: 1440, height: 960 };
const small = { width: 390, height: 844 };
const endpoints = /\/api\/(chat|code|image|video|music|guide)$/;

async function visibilityProblem(element: Locator) {
    await expect(element).toBeVisible();
    const problem = await element.evaluate(async el => {
        // Includes clipping by scrollable parents, even when the box fits the viewport.
        const ratio = await new Promise<number>(resolve => {
            const observer = new IntersectionObserver(([entry]) => {
                observer.disconnect();
                resolve(entry.intersectionRatio);
            });
            observer.observe(el);
        });
        if (ratio < 1) return Math.round(ratio * 100) + '% visible';
        const { x, y, width, height } = el.getBoundingClientRect();
        // The corners of a circular send button are outside its hit target.
        const points = el.matches('button') ? [0.2, 0.5, 0.8] : [0.1, 0.5, 0.9];
        const clear = points.every(i => points.every(j => el.contains(document.elementFromPoint(x + i * width, y + j * height))));
        return clear ? '' : 'covered';
    });
    return problem && element + ' ' + problem;
}

// One guest, one visit. Resize the same drafts so visual checks never send a request twice.
test('Public AI guest screens and live prompt privacy', async ({ page }, info) => {
    const start = Date.now();
    const errors: string[] = [];
    const failures: string[] = [];
    let unavailableSeen = false;
    const note = page.locator('.lk-privacy');
    const edit = button(page, 'Edit');
    const confirm = button(page, 'Send anyway');
    const composer = page.locator('#lk-composer');
    const send = button(page, 'Send message');
    const shot = (name: string) => page.screenshot({
        path: join(process.env.LIVE_SCREENSHOTS || info.outputDir, name + '.png'), animations: 'disabled',
    });

    await page.addInitScript(message => {
        document.addEventListener('securitypolicyviolation', e => console.error('CSP ' + e.violatedDirective));
        new MutationObserver(() => {
            if (document.body?.innerText.includes(message)) console.error(message);
        }).observe(document, { childList: true, subtree: true });
    }, unavailable);
    page.on('pageerror', e => errors.push('Page error ' + e.name));
    page.on('console', m => {
        if (m.type() !== 'error') return;
        if (m.text().includes(unavailable)) unavailableSeen = true;
        if (endpoints.test(m.location().url) && m.text().startsWith('Failed to load resource: the server responded with a status of 422')) return;
        errors.push(m.text().slice(0, 150));
    });
    page.on('requestfailed', r => errors.push(r.failure()?.errorText + ' ' + new URL(r.url()).pathname));
    page.on('response', r => {
        if (r.status() >= 400 && !(endpoints.test(r.url()) && r.status() === 422)) {
            errors.push(r.status() + ' ' + new URL(r.url()).pathname);
        }
    });

    async function check(name: string, run: () => Promise<void>) {
        const before = Date.now();
        let problem = '';
        try {
            await run();
        } catch (error) {
            problem = String(error).split('\n').slice(0, 6).join(' ');
        }
        const completed = !problem;
        if (errors.length) problem += ' ' + [...new Set(errors.splice(0))].join(', ');
        if (problem) {
            failures.push(name);
            await shot('FAIL-' + name).catch(() => failures.push('screenshot-' + name));
        }
        console.log(problem ? 'FAIL' : 'PASS', name, Date.now() - before + 'ms', problem);
        return completed;
    }

    async function views(name: string, heading: Locator, box?: Locator, submit?: Locator, warning = false) {
        for (const theme of warning ? ['dark', 'light'] : ['light', 'dark']) {
            if (await page.locator('html').getAttribute('data-theme') !== theme) {
                await page.setViewportSize(wide);
                await button(page, theme === 'light' ? 'Light' : 'Dark').click();
            }
            for (const size of warning ? [small, wide] : [wide, small]) {
                const id = [name, size.width, theme].join('-');
                await check(id, async () => {
                    await page.setViewportSize(size);
                    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
                    await page.evaluate(() => document.fonts.ready);
                    await shot(id);
                    await expect(heading).toBeVisible();
                    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 'overflow').toBeLessThanOrEqual(0);
                    if (!box || !submit) return;
                    const controls = warning ? [note, edit, note.locator('.lk-notice__text'), box, submit] : [box, submit];
                    if (name === 'number-lyrics') controls.push(composer);
                    if (warning && await confirm.count()) controls.push(confirm);
                    const problems = (await Promise.all(controls.map(visibilityProblem))).filter(Boolean);
                    if (problems.length) throw new Error(problems.join(', '));
                    if (!warning) return;
                    const a = (await note.boundingBox())!;
                    const b = (await box.boundingBox())!;
                    expect(a.y + a.height <= b.y || b.y + b.height <= a.y, 'note overlaps editor').toBe(true);
                    const contrast = await note.evaluate(el => {
                        function luminance(color: string) {
                            const [r, g, b] = color.match(/\d+/g)!.map(v => Number(v) / 255)
                                .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
                            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
                        }
                        const text = getComputedStyle(el.querySelector('.lk-notice__text')!);
                        const bg = luminance(getComputedStyle(el).backgroundColor);
                        const fg = luminance(text.color);
                        return parseFloat(text.fontSize) >= 16 ? (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) : 0;
                    });
                    expect(contrast).toBeGreaterThanOrEqual(4.5);
                });
            }
        }
        await page.setViewportSize(wide);
    }

    // Permit a single matching submission per click. Never override a warning outside the address example.
    let permit = '';
    const requests: number[] = [];
    let replies = 0;
    await page.route(endpoints, async route => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        const confirmed = req.headers()['x-privacy-confirmed'];
        const body = req.postDataJSON();
        const draft = body.messages?.at(-1)?.content ?? body.question ?? (body.lyrics || body.prompt);
        if (req.method() !== 'POST' || permit !== path + ':' + draft + ':' + (confirmed ?? '')) {
            errors.push('Unexpected submission ' + path);
            return route.abort();
        }
        permit = '';
        await route.continue();
    });

    async function submit(mode: string, draft: string, action: Locator) {
        if (requests.length >= 19) await delay(Math.max(0, requests.at(-19)! + 61_000 - Date.now()));
        const path = '/api/' + mode;
        permit = path + ':' + draft + ':' + (action === confirm ? '1' : '');
        const sent = Date.now();
        requests.push(sent);
        try {
            const [response] = await Promise.all([page.waitForResponse('**' + path), action.click()]);
            console.log('HTTP', mode, response.status(), Date.now() - sent + 'ms');
            if (response.status() === 200) replies++;
            if (response.status() === 422) {
                await expect(note).toBeVisible();
                const text = await note.locator('.lk-notice__text').innerText();
                if (text.includes(unavailable)) console.log('FAIL d3 unavailable', mode, new Date().toISOString());
            }
            return response;
        } finally {
            permit = '';
        }
    }

    async function flagged(mode: string, box: Locator, submitButton: Locator, draft = number, kind: keyof typeof notes = 'number') {
        const label = kind + '-' + (draft === number && mode === 'music' && box !== composer ? 'lyrics' : mode);
        for (let attempt = 1; attempt <= 2; attempt++) {
            let different = false;
            const ok = await check(label + '-' + attempt, async () => {
                // Let the real composer wrap the draft at phone width before resizing.
                await page.setViewportSize(small);
                await box.fill(draft);
                const result = await submit(mode, draft, submitButton);
                expect(result.status()).toBe(422);
                const actual = await note.locator('.lk-notice__text').innerText();
                different = actual !== notes[kind];
                expect(actual).toBe(notes[kind]);
                await expect(edit).toBeVisible();
                if (kind === 'address') await expect(confirm).toBeVisible();
                else await expect(confirm).toHaveCount(0);
                await expect(box).toHaveValue(draft);
                await expect(page.locator('.lk-thread .lk-msg--assistant, .lk-thread audio, .lk-thread video, .lk-thread img, .lk-spinner')).toHaveCount(0);
                await expect(page.locator('.lk-msg--user').filter({ hasText: draft })).toHaveCount(0);
                await views(label, note, box, submitButton, true);
                if (kind !== 'address') {
                    await edit.click();
                    await expect(box).toBeFocused();
                    await expect(box).toHaveValue(draft);
                    await expect(note).toHaveCount(0);
                    await box.clear();
                }
            });
            if (!different || attempt === 2) return ok;
            await edit.click();
        }
    }

    async function reply(name: string, draft: string, action: Locator) {
        const previous = await button(page, 'Print').count();
        for (let attempt = 1; attempt <= 2; attempt++) {
            let unexpectedNote = false;
            await check(name + '-' + attempt, async () => {
                if (action === send) await composer.fill(draft);
                const result = await submit('chat', draft, action);
                unexpectedNote = result.status() === 422;
                expect(result.status()).toBe(200);
                await expect(note).toHaveCount(0);
                const stream = await result.text();
                expect(stream).toMatch(/^data:\s*\[DONE\]\s*$/m);
                expect(stream).not.toMatch(/"finish_reason"\s*:\s*"(length|error|content_filter)"/);
                await expect(button(page, 'Print')).toHaveCount(previous + 1);
                await expect(page.locator('.lk-thread .lk-msg--assistant .lk-msg__body').last()).toHaveText(/\S/);
                await expect(page.getByText('Answer ready', { exact: true })).toBeAttached();
                await shot(name);
            });
            if (!unexpectedNote || attempt === 2 || action === confirm) break;
            await edit.click();
        }
    }

    // Bootstrap through the shared cookie jar. The code never enters the page, screenshot or failure message.
    const path = '/l/' + libraryNameToUrlSlug(library);
    const gate = await page.request.get(path, { params: { access }, maxRedirects: 0 }).catch(() => null);
    expect(gate?.status(), 'kiosk access').toBe(307);
    await visit(page, path, 'Sign in');
    const [login] = await Promise.all([page.waitForResponse('**/api/auth/guest'), button(page, 'Continue as guest').click()]);
    const { user, token } = await login.json();
    try {
        expect(user).toMatchObject({ role: 'GUEST', library, username: guestUsernameForLibrary(library) });
        await expect(page.locator('h1')).toHaveText(home);
        console.log('PASS Public AI guest', Date.now() - start + 'ms');
        await views('home', page.getByRole('heading', { name: home }));
        await check('open-resources', async () => {
            await visit(page, '/resources', 'Resources');
            await expect(page.locator('.lk-page__meta')).toHaveText(library);
            await views('resources', page.getByRole('heading', { name: 'Resources', exact: true }));
        });

        let safe = false;
        for (const [mode, title] of [
            ['chat', chat], ['code', 'What would you like to build?'], ['image', 'What should the picture show?'],
            ['video', 'What should happen in your clip?'], ['music', 'What should your song sound like?'],
        ]) {
            const opened = await check('open-' + mode, async () => {
                await visit(page, '/' + mode, title);
                await button(page, 'Skip tour').click();
            });
            if (!opened) continue;
            const action = ['chat', 'code'].includes(mode) ? send : button(page, 'Make ' + mode);
            await views(mode, page.getByRole('heading', { name: title }), composer, action);
            if (mode === 'chat') {
                safe = !!await flagged(mode, composer, action);
                const question = page.getByLabel('Ask your own question');
                const ask = button(page, 'Ask the guide');
                if (!await check('open-guide', async () => {
                    await button(page, 'Learning guide').click();
                    await button(page, "I'm new to technology and AI tools").click();
                    await expect(question).toBeEditable();
                })) continue;
                await views('guide', page.getByRole('heading', { name: 'Learning guide' }), question, ask);
                if (safe) await flagged('guide', question, ask);
            } else if (safe && replies === 0) {
                await flagged(mode, composer, action);
                if (mode === 'music' && replies === 0) {
                    await composer.fill('Gentle piano melody');
                    await button(page, 'Add your own words').click();
                    await flagged(mode, page.getByLabel('Your words (optional)'), action);
                }
            }
        }
        expect(replies, 'no generation during number checks').toBe(0);
        await visit(page, '/chat', chat);
        await flagged('chat', composer, send, password, 'password');
        expect(replies).toBe(0);
        if (await flagged('chat', composer, send, address, 'address')) await reply('confirmed', address, confirm);
        if (replies < 2) await reply('ordinary', ordinary, send);
        expect(replies).toBe(2);
    } finally {
        const headers = { Authorization: 'Bearer ' + token };
        await check('sign-out', async () => {
            await page.setViewportSize(wide);
            if (!await button(page, 'End session').isVisible()) await visit(page, '/dashboard', home);
            const [logout] = await Promise.all([page.waitForResponse('**/api/auth/logout'), button(page, 'End session').click()]);
            expect(logout.status()).toBe(200);
            await expect(page).toHaveURL('/');
            await expect(page.locator('h1')).toHaveText('Sign in');
            expect(await page.evaluate(() => [...Object.keys(sessionStorage), ...Object.keys(localStorage).filter(k => k !== 'theme')])).toEqual([]);
            await shot('sign-out');
        });
        const ended = (await page.request.get('/api/auth/me', { headers })).status();
        if (ended !== 401) await page.request.post('/api/auth/logout', { headers });
        expect(ended, 'ended guest session').toBe(401);
        console.log(unavailableSeen ? 'FAIL' : 'PASS', 'd3 availability', Date.now() - start + 'ms');
        console.log('TOTAL', Date.now() - start + 'ms', requests.length, 'submissions', replies, 'accepted');
    }
    expect([...failures, ...errors]).toEqual([]);
});
