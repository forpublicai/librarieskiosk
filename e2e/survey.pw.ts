import { expect, type Page } from '@playwright/test';
import { PrismaPg } from '@prisma/adapter-pg';
import { access, button, guest, login, test, unlock, visit } from './fixtures';

// The browser clock is moved instead of the threshold, so these tests prove
// the real five minutes. The database is the disposable one from run.sh.
const database = new PrismaPg({ connectionString: process.env.DATABASE_URL! }).connect();
async function sql(query: string): Promise<Record<string, unknown>[]> {
    const { columnNames, rows } = await (await database).queryRaw({ sql: query, args: [], argTypes: [] });
    return rows.map(row => Object.fromEntries(columnNames.map((name, i) => [name, row[i]])));
}
/** Without the kiosk's own library cookie, a saved library name can only come from the session. */
async function forgetKioskLibrary(page: Page) {
    expect((await page.request.get('/?access=' + access)).status()).toBe(200);
    expect((await (await page.request.get('/api/resources')).json()).library).toBeNull();
}
const savedSurveys = () => sql('SELECT * FROM "SurveyResponse"');

test.beforeEach(async ({ page }) => {
    await sql('DELETE FROM "SurveyResponse"');
    await page.clock.install();
});
test.afterAll(async () => (await database).dispose());

const survey = (page: Page) => page.getByRole('dialog', { name: /Quick survey|How was your visit|Thank you/ });
const question = (page: Page, name: string) => survey(page).getByRole('radiogroup', { name, exact: true });
const choose = (page: Page, name: string, answer: string) =>
    question(page, name).locator('label').filter({ hasText: answer }).click();

const FAMILIAR = 'On a scale of 1-5, how familiar are you with using AI tools?';
const TASKS_DONE = 'Were you able to complete your intended tasks today?';
const TASK_COUNT = 'How many tasks did you complete?';
const USED_GUIDE = 'Did you use the Learning Guide feature in any tool?';
const GUIDE_HELP = 'On a scale of 1-5, how helpful was it?';

async function chat(page: Page, prompt: string) {
    await visit(page, '/chat', 'What would you like to ask?');
    await button(page, 'Skip tour').click();
    await page.getByPlaceholder('Ask anything…').fill(prompt);
    await button(page, 'Send message').click();
    await expect(page.getByText(`Answer: café ☕ for ${prompt}`, { exact: true })).toBeVisible();
}

/** Nothing of the visit is left in the browser. Only the theme belongs to the device. */
async function expectWiped(page: Page) {
    await expect(page).toHaveURL('/');
    await expect(page.locator('h1')).toHaveText('Sign in');
    expect(await page.evaluate(() => Object.keys(sessionStorage))).toEqual([]);
    expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key !== 'theme'))).toEqual([]);
}

async function expectCleanNextGuest(page: Page, oldPrompt: string) {
    await expect(survey(page)).toHaveCount(0);
    await button(page, 'Continue as guest').click();
    await expect(page.locator('h1')).toHaveText('What would you like to do today?');
    await visit(page, '/chat', 'What would you like to ask?');
    await expect(page.getByText(oldPrompt)).toHaveCount(0);
}

test('floating button opens the survey and saves every answer without identity', async ({ page }) => {
    await guest(page);
    await forgetKioskLibrary(page);
    const opener = button(page, 'Quick survey');
    await opener.click();
    await choose(page, FAMILIAR, '4');
    await choose(page, 'On a scale of 1-5, how useful do you find the kiosk?', '5');
    await expect(question(page, 'How often do you use AI tools each week?').locator('label')).toHaveText([
        'Never (I am a first-time or non-user)', 'Rarely (Less than once a week)', 'Occasionally (1–2 times per week)',
        'Frequently (3–5 times per week)', 'Daily (Every day)',
    ]);
    await choose(page, 'How often do you use AI tools each week?', 'Occasionally');
    await choose(page, 'Has Public AI in the library increased your interest in using or exploring AI?', 'Unsure');
    await choose(page, 'Do you have a personal subscription to one or more AI tools at home?', 'No');
    await button(page, 'Next').click();
    await choose(page, 'On a scale of 1-5, how would you rate your latest experience with the Public AI kiosk?', '3');
    await choose(page, TASKS_DONE, 'Yes');
    await choose(page, TASK_COUNT, '5+');
    await choose(page, USED_GUIDE, 'Yes');
    await choose(page, GUIDE_HELP, '2');
    await choose(page, 'Did you use the kiosk any other time in the past?', 'Yes');
    await page.getByLabel('Any additional feedback').fill('  More chairs, please  ');
    const sent = page.waitForRequest('**/api/survey');
    await button(page, 'Send answers').click();
    expect((await sent).headers()).not.toHaveProperty('authorization');
    await expect(survey(page)).toHaveAccessibleName('Thank you');

    const [row, ...others] = await savedSurveys();
    expect(others).toEqual([]);
    // toEqual on the whole row: a new column that could identify a patron fails here.
    expect(row).toEqual({
        id: expect.stringMatching(/^[0-9a-f-]{36}$/), submittedAt: expect.stringMatching(/T\d\d:00:00/),
        libraryName: 'Pottsboro, TX', trigger: 'button', sessionLength: 'under_5_min',
        aiFamiliarity: 4, kioskUsefulness: 5, aiFrequency: 'occasionally', increasedInterest: 'unsure', hasSubscription: false,
        experienceRating: 3, completedTasks: true, tasksCompleted: 5, usedGuide: true, guideHelpfulness: 2, usedBefore: true,
        comment: 'More chairs, please',
    });

    await button(page, 'Done').click();
    await expect(survey(page)).toHaveCount(0);
    await expect(opener).toBeFocused();
    // Someone who already answered is not asked again on the way out.
    await page.clock.fastForward('05:01');
    await button(page, 'End session').click();
    await expectWiped(page);
    await expect(survey(page)).toHaveCount(0);
});

test('a second guest cannot read the previous guest’s usage on the same kiosk', async ({ page }) => {
    const firstLogin = page.waitForResponse('**/api/auth/guest').then(response => response.json());
    await guest(page);
    const first = await firstLogin;
    expect(first.user.username).toBe('guest_pottsboro_tx');
    const guestChats = () => sql(`
        SELECT l.prompt, l."creditsUsed" FROM "UsageLog" l JOIN "User" u ON u.id = l."userId"
        WHERE u.username = 'guest_pottsboro_tx' AND l.mode = 'chat' ORDER BY l."createdAt"
    `);
    const before = await guestChats();
    const prompt = 'Write my private letter';
    await chat(page, prompt);
    expect(await guestChats()).toEqual([...before, { prompt: '', creditsUsed: 0 }]);
    await button(page, 'End session').click();
    await expectWiped(page);

    const secondLogin = page.waitForResponse('**/api/auth/guest').then(response => response.json());
    await expectCleanNextGuest(page, prompt);
    const second = await secondLogin;
    expect(second.user.id).toBe(first.user.id);
    expect(second.token).not.toBe(first.token);
    const response = await page.request.get('/api/account/usage', {
        headers: { Authorization: `Bearer ${second.token}` },
    });
    expect(response.status(), 'second guest usage history').toBe(403);
    expect(await response.text()).not.toContain(prompt);
});

test('ending a session within five minutes shows no survey and wipes the chat', async ({ page }) => {
    await guest(page);
    await chat(page, 'Early exit');
    await page.clock.fastForward('04:30');
    await button(page, 'End session').click();
    await expectWiped(page);
    await page.clock.runFor(1000);
    await expect(survey(page)).toHaveCount(0);
    await expectCleanNextGuest(page, 'Early exit');
});

for (const ending of ['skip', 'escape', 'walk away', 'submit']) {
    test('ending a longer session offers the survey after the wipe: ' + ending, async ({ page }) => {
        await guest(page);
        await chat(page, 'Private question');
        await forgetKioskLibrary(page);
        await page.clock.fastForward('05:01');
        await button(page, 'End session').click();
        await expect(survey(page)).toHaveAccessibleName('How was your visit?');
        // The wipe is finished before the patron touches the survey.
        await expectWiped(page);
        await expect(page.getByText('Private question')).toHaveCount(0);

        await choose(page, FAMILIAR, '1');
        if (ending === 'skip') await button(page, 'Skip survey').click();
        if (ending === 'escape') await page.keyboard.press('Escape');
        if (ending === 'walk away') {
            await page.clock.fastForward('02:01');
            await expect(page.getByText('Are you still there?')).toBeVisible();
            await page.keyboard.press('Shift');
            await expect(page.getByText('Are you still there?')).toHaveCount(0);
            await page.clock.fastForward('02:31');
        }
        if (ending === 'submit') {
            await button(page, 'Next').click();
            await button(page, 'Send answers').click();
            await expect(survey(page)).toHaveAccessibleName('Thank you');
            await page.clock.fastForward('00:09');
        }
        await expectWiped(page);
        await expectCleanNextGuest(page, 'Private question');
        expect(await sql('SELECT "libraryName", "trigger", "sessionLength", "aiFamiliarity" FROM "SurveyResponse"'))
            .toEqual(ending === 'submit' ? [{ libraryName: 'Pottsboro, TX', trigger: 'exit', sessionLength: '5_to_15_min', aiFamiliarity: 1 }] : []);
    });
}

test('patron sign-out frees the kiosk before the survey, and a late reply does not sign them back in', async ({ page }) => {
    await unlock(page);
    await login(page, 'patron', 'test-patron');
    await expect(page.locator('h1')).toHaveText('Hi patron, what would you like to do today?');
    await visit(page, '/chat', 'What would you like to ask?');
    await button(page, 'Skip tour').click();
    await page.evaluate(() => {
        localStorage.setItem('theme', 'dark');
        localStorage.setItem('cm_patron_chat', 'true');
        localStorage.setItem('guide_tier_patron', '2');
        sessionStorage.setItem('mediaUrlCache:v1:example', 'private URL');
    });
    // The visit length must survive the full page loads above.
    await page.clock.fastForward('05:01');

    // Hold the profile refresh that follows a reply until sign-out has finished.
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    let refreshes = 0;
    await page.route('**/api/auth/me', async route => {
        refreshes++;
        const response = await route.fetch();
        await held;
        await route.fulfill({ response });
    });
    await page.getByPlaceholder('Ask anything…').fill('Late reply');
    await button(page, 'Send message').click();
    await expect.poll(() => refreshes).toBe(1);
    await button(page, 'Sign out').click();
    await expect(survey(page)).toHaveAccessibleName('How was your visit?');
    expect(await sql('SELECT * FROM "ActiveSession" WHERE "library" = \'Pottsboro, TX\'')).toEqual([]);
    const late = page.waitForResponse('**/api/auth/me');
    release();
    await (await late).finished();
    await page.clock.runFor(1000);
    await button(page, 'Skip survey').click();
    await expectWiped(page);
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('dark');
});

test('survey works by keyboard with large targets and follow-ups only on yes', async ({ page }) => {
    await guest(page);
    const opener = button(page, 'Quick survey');
    await opener.focus();
    await page.keyboard.press('Enter');
    await expect(button(page, 'Close')).toBeFocused();
    const targets = survey(page).locator('button, label:has(input[type=radio]), textarea');
    const expectLargeTargets = async () => {
        for (const box of await targets.evaluateAll(all => all.map(el => {
            const { width, height } = el.getBoundingClientRect();
            return { text: el.textContent, small: width < 44 || height < 44 };
        }))) expect(box).toMatchObject({ small: false });
    };
    await expectLargeTargets();

    await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowRight');
    await expect(question(page, FAMILIAR).getByRole('radio', { name: '2', exact: true })).toBeChecked();
    await expect(question(page, FAMILIAR).getByRole('radio', { name: '1 Not familiar' })).not.toBeChecked();
    await expect(question(page, FAMILIAR).getByRole('radio', { name: '5 Very familiar' })).toBeVisible();

    await button(page, 'Next').press('Enter');
    await expect(page.getByRole('heading', { name: 'Step 2 of 2: Your visit' })).toBeFocused();
    for (const [parent, followUp] of [[TASKS_DONE, TASK_COUNT], [USED_GUIDE, GUIDE_HELP]]) {
        await expect(question(page, followUp)).toHaveCount(0);
        await choose(page, parent, 'Yes');
        await expect(question(page, followUp)).toBeVisible();
        await choose(page, followUp, '3');
        await choose(page, parent, 'No');
        await expect(question(page, followUp)).toHaveCount(0);
    }
    await expectLargeTargets();
    // Focus stays in the dialog all the way round.
    for (let i = 0; i < 12; i++) {
        await page.keyboard.press('Tab');
        expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest('dialog'))).toBe(true);
    }
    // Back keeps the answers; a "No" drops the follow-up that was answered before it.
    await button(page, 'Back').click();
    await expect(question(page, FAMILIAR).getByRole('radio', { name: '2', exact: true })).toBeChecked();
    await button(page, 'Next').click();
    await button(page, 'Send answers').click();
    await expect(survey(page)).toHaveAccessibleName('Thank you');
    expect(await savedSurveys()).toMatchObject([{
        aiFamiliarity: 2, completedTasks: false, tasksCompleted: null, usedGuide: false, guideHelpfulness: null,
    }]);
    await button(page, 'Done').press('Enter');
    await opener.press('Enter');
    await expect(question(page, FAMILIAR).getByRole('radio', { checked: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(survey(page)).toHaveCount(0);
    await expect(opener).toBeFocused();
});

test('idle kiosk closes the survey, then signs out without a new one', async ({ page }) => {
    await guest(page);
    await button(page, 'Quick survey').click();
    await button(page, 'Next').click();
    await page.getByLabel('Any additional feedback').fill('Half a thought');
    await page.clock.fastForward('02:31');
    await expect(survey(page)).toHaveCount(0);
    await expect(page.locator('h1')).toHaveText('What would you like to do today?');
    await page.clock.fastForward('10:01');
    await expectWiped(page);
    await expect(survey(page)).toHaveCount(0);
    await button(page, 'Quick survey').click();
    await button(page, 'Next').click();
    await expect(page.getByLabel('Any additional feedback')).toHaveValue('');
});

test('survey API rejects bad input, and a failed save never traps the patron', async ({ page, playwright, baseURL, expected }) => {
    const outside = await playwright.request.newContext({ baseURL });
    expect((await outside.post('/api/survey', { data: { trigger: 'button', aiFamiliarity: 3 } })).status()).toBe(403);
    await outside.dispose();

    await unlock(page);
    for (const data of [
        '{not json', {}, { trigger: 'button' }, { trigger: 'other', aiFamiliarity: 3 }, { trigger: 'button', aiFamiliarity: 6 },
        { trigger: 'button', completedTasks: false, tasksCompleted: 2 }, { trigger: 'button', comment: 'x'.repeat(1001) },
    ]) {
        const response = await page.request.post('/api/survey', { data, headers: { 'content-type': 'application/json' } });
        expect(response.status(), JSON.stringify(data)?.slice(0, 80)).toBe(400);
    }
    expect(await savedSurveys()).toEqual([]);

    await button(page, 'Quick survey').click();
    await button(page, 'Next').click();
    await button(page, 'Send answers').click();
    await expect(page.getByText('There is nothing to send yet')).toBeVisible();
    await choose(page, TASKS_DONE, 'No');
    // A real database failure, not a mocked response.
    await sql('ALTER TABLE "SurveyResponse" RENAME TO "SurveyResponseAway"');
    try {
        expected.add('500 /api/survey');
        await button(page, 'Send answers').click();
        await expect(page.getByRole('alert').filter({ hasText: 'Your answers were not sent' })).toBeVisible();
    } finally {
        await sql('ALTER TABLE "SurveyResponseAway" RENAME TO "SurveyResponse"');
    }
    await expect(question(page, TASKS_DONE).getByRole('radio', { name: 'No' })).toBeChecked();
    await button(page, 'Send answers').click();
    await expect(survey(page)).toHaveAccessibleName('Thank you');
    // Nobody is signed in here, so the library comes from the kiosk's cookie.
    expect(await savedSurveys()).toMatchObject([{ libraryName: 'Pottsboro, TX', completedTasks: false }]);
    await button(page, 'Done').click();

    // A server that never answers must not hold the patron either.
    await page.route('**/api/survey', () => {});
    await button(page, 'Quick survey').click();
    await choose(page, FAMILIAR, '3');
    await button(page, 'Next').click();
    await button(page, 'Send answers').click();
    await button(page, 'Skip survey').click();
    await expect(survey(page)).toHaveCount(0);
});

test('staff are not surveyed', async ({ page }) => {
    await unlock(page);
    await expect(button(page, 'Quick survey')).toBeVisible();
    await login(page, 'admin_pottsboro');
    await expect(page).toHaveURL('/dashboard');
    await expect(button(page, 'Sign out')).toBeVisible();
    await expect(button(page, 'Quick survey')).toHaveCount(0);
    await page.clock.fastForward('05:01');
    await button(page, 'Sign out').click();
    await expectWiped(page);
    await expect(survey(page)).toHaveCount(0);
});
