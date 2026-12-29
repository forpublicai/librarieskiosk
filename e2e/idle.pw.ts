import { expect, type Page } from '@playwright/test';
import { button, guest, login, test, unlock, visit } from './fixtures';

// The browser clock is moved by hand, so the real 9 and 10 minute limits run.
const MINUTE = 60_000;
const idleWarning = (page: Page) => page.getByRole('alertdialog', { name: 'Are you still there?' });

async function draftIn(page: Page, path: string, title: string, text: string) {
    await visit(page, path, title);
    await button(page, 'Skip tour').click();
    await page.getByLabel('Message', { exact: true }).fill(text);
}

/** Stop the browser clock in every tab, then make the last activity exactly now. */
async function pauseClock(page: Page) {
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + MINUTE);
    await page.mouse.move(200, 200);
}

test('11 minutes of work in one tab outlasts an idle tab', async ({ page, context }) => {
    await context.clock.install();
    await unlock(page);
    await login(page, 'patron', 'test-patron');
    await expect(page).toHaveURL('/dashboard');
    await draftIn(page, '/chat', 'What would you like to ask?', 'Letter to the council');
    const idleTab = await context.newPage();
    await visit(idleTab, '/dashboard', 'Hi patron, what would you like to do today?');
    await pauseClock(page);

    for (let minute = 1; minute <= 11; minute++) {
        await context.clock.runFor(MINUTE);
        await page.mouse.move(200 + minute, 200);
        await expect(idleWarning(page)).toBeHidden();
        await expect(idleWarning(idleTab)).toBeHidden();
    }
    await expect(idleTab.locator('h1')).toHaveText('Hi patron, what would you like to do today?');
    await expect(page.locator('textarea')).toHaveValue('Letter to the council');

    // The server's copy of a patron session needs the answer straight away, not at the next tick.
    await context.clock.runFor(9 * MINUTE);
    const heartbeat = page.waitForRequest(request => request.url().endsWith('/api/auth/heartbeat'));
    await button(page, 'Keep going').click();
    expect((await (await heartbeat).response())?.status()).toBe(204);

    await context.clock.resume();
    await button(page, 'Send message').click();
    await expect(page.getByText('Answer: café ☕ for Letter to the council', { exact: true })).toBeVisible();
    // Signing out in one tab signs out the other.
    await button(idleTab, 'Sign out').click();
    for (const tab of [idleTab, page]) await expect(tab.locator('h1')).toHaveText('Sign in');
});

test('idle tabs warn at 9 minutes, keep going on request and end at 10', async ({ page, context }) => {
    await context.clock.install();
    await guest(page);
    await draftIn(page, '/chat', 'What would you like to ask?', 'Dear landlord');
    const other = await context.newPage();
    await draftIn(other, '/code', 'What would you like to build?', 'Dear landlord');
    const tabs = [page, other];
    await pauseClock(page);

    const idleUntilWarning = async () => {
        await context.clock.runFor(9 * MINUTE - 1000);
        for (const tab of tabs) await expect(idleWarning(tab)).toBeHidden();
        await context.clock.runFor(1000);
        for (const tab of tabs) await expect(idleWarning(tab)).toContainText('ends in 60 seconds');
    };
    const keep = button(page, 'Keep going');
    for (const answer of [
        () => keep.click(),
        // Enter must not reach the draft behind the dialog and send it.
        () => page.keyboard.press('Enter'),
        () => page.keyboard.press('Escape'),
        () => page.mouse.click(5, 5),
    ]) {
        await idleUntilWarning();
        await expect(keep).toBeFocused();
        expect((await keep.boundingBox())!.height).toBeGreaterThanOrEqual(56);
        await answer();
        for (const tab of tabs) {
            await expect(idleWarning(tab)).toBeHidden();
            await expect(tab.locator('textarea')).toHaveValue('Dear landlord');
        }
        await expect(page.locator('textarea')).toBeFocused();
    }

    await idleUntilWarning();
    // A bumped mouse is not an answer.
    await page.mouse.move(300, 300);
    await context.clock.runFor(MINUTE - 1000);
    for (const tab of tabs) {
        await expect(idleWarning(tab)).toContainText('ends in 1 second.');
        await expect(tab.locator('textarea')).toHaveValue('Dear landlord');
    }
    await context.clock.runFor(1000);
    for (const tab of tabs) {
        await expect(tab).toHaveURL('/');
        await expect(tab.locator('h1')).toHaveText('Sign in');
        await expect(idleWarning(tab)).toBeHidden();
        expect(await tab.evaluate(() => [
            ...Object.keys(localStorage).filter(key => key === 'kiosk_token' || key === 'kiosk_last_activity'),
            ...Object.keys(sessionStorage).filter(key => key.startsWith('kiosk_guest_')),
        ])).toEqual([]);
    }

    await context.clock.resume();
    await button(page, 'Continue as guest').click();
    await expect(page.locator('h1')).toHaveText('What would you like to do today?');
    await visit(page, '/chat', 'What would you like to ask?');
    await expect(page.locator('textarea')).toHaveValue('');
    await expect(idleWarning(page)).toBeHidden();
});
