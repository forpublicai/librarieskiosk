import { expect, type Locator, type Page } from '@playwright/test';
import { button, guest as signInAsGuest } from './fixtures';

/** Continue as guest. The first-visit tour opens over a page after a moment, so skip it as a patron would. */
export async function guest(page: Page) {
    await page.addLocatorHandler(button(page, 'Skip tour'), skip => skip.click());
    await signInAsGuest(page);
}

/** Records what the page's status line tells a screen reader, one entry per change. */
export async function listen(page: Page) {
    const spoken: string[] = [];
    await page.exposeFunction('recordSpoken', (text: string) => { if (text) spoken.push(text); });
    const line = page.locator('p[role="status"]');
    await expect(line, 'the page has a status line for screen readers').toBeAttached();
    await line.evaluate(status => {
        new MutationObserver(() => (window as unknown as { recordSpoken(text: string): void })
            .recordSpoken(status.textContent ?? '')).observe(status, { childList: true, characterData: true, subtree: true });
    });
    return spoken;
}

/** Clicks Print with the dialog replaced, and returns the text on paper and the number of pages. */
export async function print(page: Page, trigger: Locator, check?: () => Promise<void>) {
    await page.evaluate(() => { window.print = () => { document.documentElement.dataset.printed = 'yes'; }; });
    await trigger.click();
    await expect(page.locator('html')).toHaveAttribute('data-printed', 'yes');
    await page.emulateMedia({ media: 'print' });
    const text = await page.locator('body').innerText();
    await check?.();
    const pdf = (await page.pdf({ format: 'Letter' })).toString('latin1');
    await page.emulateMedia({ media: null });
    await expect(page.locator('.lk-print')).toHaveCount(0);
    return { text, pages: pdf.match(/\/Type\s*\/Page\b/g)?.length };
}

export async function formattedReply(page: Page) {
    await page.locator('textarea').fill('Cover letter help');
    await button(page, 'Send message').click();
    const reply = page.locator('.lk-msg--assistant').last();
    await expect(reply.getByText('Sign your name last.')).toBeVisible();
    await expect(reply.getByRole('heading', { name: 'How to write a cover letter' })).toBeVisible();
    await expect(reply.getByRole('listitem').first()).toHaveText('Read the job post');
    await expect(reply.getByRole('cell', { name: 'Write a draft' })).toBeVisible();
    await expect(reply.locator('strong')).toHaveText('one clear reason');
    await expect(reply).not.toContainText(/###|\|---|\*\*|\]\(/);

    // The only link is the web address. Hostile links and HTML stay as text and never run.
    const link = reply.getByRole('link');
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute('href', 'https://www.usajobs.gov/search');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(reply).toContainText('USAJOBS (www.usajobs.gov/search)');
    await expect(reply).toContainText('<script>window.hacked=1</script>');
    await expect(reply.locator('script, img')).toHaveCount(0);
    expect(await page.evaluate(() => 'hacked' in window)).toBe(false);

    const trigger = reply.getByRole('button', { name: 'Print', exact: true });
    await expect(trigger, 'the thread scrolls far enough to show Print').toBeInViewport({ ratio: 1 });
    const { text, pages } = await print(page, trigger);
    expect(text).toMatch(/^How to write a cover letter[^]*Sign your name last\.\s+Made with AI\. Check important facts\.$/);
    expect(text).not.toMatch(/Answer: café|Cover letter help|Copy|Learning guide|Send/);
    expect(pages).toBeGreaterThan(1);
}
