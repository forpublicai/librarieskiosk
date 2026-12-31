import { expect, type Page } from '@playwright/test';
import { button, guest, login, test, unlock, visit } from './fixtures';

// Test browsers have no on-device speech model, so this stands in for Chrome's
// recognizer. It checks the kiosk's side only, not real speech or a real microphone.
type Status = 'unavailable' | 'downloadable' | 'available';
interface FakeMic {
    installs: number;
    current: { processLocally: boolean; on: boolean } | null;
    say(...parts: string[]): void;
    fail(error: string): void;
}
declare global {
    interface Window { mic: FakeMic }
}

async function fakeRecognizer(page: Page, status: Status = 'available') {
    await page.addInitScript((initial: Status) => {
        let state = initial;
        class SpeechRecognition {
            on = false;
            onresult?: (event: object) => void;
            onerror?: (event: object) => void;
            onend?: () => void;
            local = false;
            get processLocally() { return this.local; }
            set processLocally(value: boolean) { this.local = value; }
            static async available(options: { processLocally?: boolean }) {
                return options.processLocally ? state : 'unavailable';
            }
            static async install() {
                window.mic.installs++;
                state = 'available';
                return true;
            }
            start() { this.on = true; window.mic.current = this; }
            stop() { this.on = false; setTimeout(() => this.onend?.()); }
            abort() { this.stop(); }
        }
        const current = () => window.mic.current as SpeechRecognition | null;
        window.mic = {
            installs: 0,
            current: null,
            say: (...parts) => current()?.onresult?.({ results: parts.map(transcript => [{ transcript }]) }),
            fail: error => { current()?.onerror?.({ error }); current()?.stop(); },
        };
        // Voice input asks only Google Chrome; the test browser says HeadlessChrome.
        Object.defineProperty(navigator, 'userAgentData', { value: { brands: [{ brand: 'Google Chrome' }] } });
        Object.defineProperty(window, 'SpeechRecognition', { value: SpeechRecognition, configurable: true });
    }, status);
}

const box = (page: Page) => page.locator('textarea');
const micOn = (page: Page) => page.evaluate(() => window.mic.current?.on ?? false);
const say = (page: Page, ...parts: string[]) => page.evaluate(words => window.mic.say(...words), parts);
const notice = (page: Page) => page.getByRole('dialog', { name: 'Speak instead of typing?' });

async function openChat(page: Page) {
    await visit(page, '/chat', 'What would you like to ask?');
    await button(page, 'Skip tour').click();
}

test('a patron agrees once per visit, talks, and sees the words appear', async ({ page }) => {
    await fakeRecognizer(page);
    await guest(page);
    await openChat(page);

    await button(page, 'Speak').click();
    await expect(notice(page)).toContainText('does not leave this computer');
    expect(await micOn(page)).toBe(false);
    await button(page, 'Type instead').click();
    await expect(notice(page)).toBeHidden();
    expect(await micOn(page)).toBe(false);

    await box(page).fill('Write a letter.');
    await button(page, 'Speak').click();
    await button(page, 'Turn on microphone').click();
    await expect(page.getByText('The microphone is on.')).toBeVisible();
    expect(await page.evaluate(() => window.mic.current?.processLocally)).toBe(true);

    await say(page, 'dear');
    await expect(box(page)).toHaveValue('Write a letter. dear');
    await say(page, 'Dear landlord,', ' the heat is off');
    await expect(box(page)).toHaveValue('Write a letter. Dear landlord, the heat is off');
    await button(page, 'Stop listening').click();
    expect(await micOn(page)).toBe(false);
    await expect(page.getByText('The microphone is on.')).toBeHidden();

    // Sending turns the microphone off, and late words do not refill the box.
    await button(page, 'Speak').click();
    await expect(notice(page)).toBeHidden();
    await expect.poll(() => micOn(page)).toBe(true);
    await say(page, 'thank you');
    await expect(box(page)).toHaveValue('Write a letter. Dear landlord, the heat is off thank you');
    await button(page, 'Send message').click();
    await expect(page.getByText('Answer: café ☕ for Write a letter. Dear landlord, the heat is off thank you', { exact: true })).toBeVisible();
    expect(await micOn(page)).toBe(false);
    await say(page, 'thank you and goodbye');
    await expect(box(page)).toHaveValue('');

    // The next patron is asked again.
    await button(page, 'End session').click();
    await expect(page.locator('h1')).toHaveText('Sign in');
    await button(page, 'Continue as guest').click();
    await expect(page.locator('h1')).toHaveText('What would you like to do today?');
    await openChat(page);
    await button(page, 'Speak').click();
    await expect(notice(page)).toBeVisible();
});

test('the microphone goes off by itself', async ({ page, context }) => {
    await context.clock.install();
    await fakeRecognizer(page, 'downloadable');
    await guest(page);
    await openChat(page);
    await context.clock.pauseAt(await page.evaluate(() => Date.now()) + 60_000);

    const speak = async () => {
        await button(page, 'Speak').click();
        await expect.poll(() => micOn(page)).toBe(true);
    };
    await button(page, 'Speak').click();
    await button(page, 'Turn on microphone').click();
    await expect.poll(() => micOn(page)).toBe(true);
    expect(await page.evaluate(() => window.mic.installs)).toBe(1);

    // Silence. Each new word restarts the wait.
    await context.clock.runFor(9_000);
    await say(page, 'hello');
    await context.clock.runFor(9_000);
    expect(await micOn(page)).toBe(true);
    await context.clock.runFor(1_000);
    expect(await micOn(page)).toBe(false);
    await expect(box(page)).toHaveValue('hello');

    // A room that is never quiet.
    await context.clock.runFor(100);
    await speak();
    for (let i = 1; i < 24; i++) {
        await context.clock.runFor(5_000);
        await say(page, 'word '.repeat(i));
        expect(await micOn(page)).toBe(true);
    }
    await context.clock.runFor(5_000);
    expect(await micOn(page)).toBe(false);

    // Typing takes over.
    await context.clock.runFor(100);
    await speak();
    await box(page).fill('typed');
    await expect.poll(() => micOn(page)).toBe(false);
    await say(page, 'late words');
    await expect(box(page)).toHaveValue('typed');

    // No microphone.
    await context.clock.runFor(100);
    await speak();
    await page.evaluate(() => window.mic.fail('audio-capture'));
    await context.clock.runFor(100);
    await expect(page.getByText('The microphone is not available on this computer.')).toBeVisible();
    await expect(button(page, 'Speak')).toBeVisible();

    // Leaving the page.
    await context.clock.resume();
    await speak();
    await button(page, 'Home').click();
    await expect(page).toHaveURL('/dashboard');
    await expect.poll(() => micOn(page)).toBe(false);
});

test('no Speak button where the library or the browser does not allow it', async ({ page, context }) => {
    await fakeRecognizer(page);
    await unlock(page);
    // Public AI is not on the list in run.sh.
    await login(page, 'superadmin', process.env.SUPER_ADMIN_PASSWORD!);
    await expect(page).toHaveURL('/dashboard');
    await openChat(page);
    await expect(button(page, 'Send message')).toBeVisible();
    await expect(button(page, 'Speak')).toHaveCount(0);

    const cloudOnly = await context.newPage();
    await fakeRecognizer(cloudOnly);
    await cloudOnly.addInitScript(() => {
        delete (window as unknown as { SpeechRecognition: { prototype: { processLocally?: boolean } } })
            .SpeechRecognition.prototype.processLocally;
    });
    await button(page, 'Sign out').click();
    await expect(page.locator('h1')).toHaveText('Sign in');
    await guest(cloudOnly);
    await openChat(cloudOnly);
    await expect(button(cloudOnly, 'Send message')).toBeVisible();
    await expect(button(cloudOnly, 'Speak')).toHaveCount(0);
});
