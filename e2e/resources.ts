import { expect, type Page } from '@playwright/test';
import jsQR from 'jsqr';
import sharp from 'sharp';
import { CHAT_STARTERS } from '../src/lib/chatStarters';
import { button, login, unlock, visit } from './fixtures';

/** Read a QR code from the screen, as a phone camera would. */
async function scan(page: Page, name: string) {
    const code = page.getByRole('img', { name, exact: true });
    await code.scrollIntoViewIfNeeded();
    const { data, info } = await sharp(await code.screenshot()).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data;
}

/** The Library admin edits Resources, then a patron and another library look at the page. */
export async function editResources(page: Page) {
    const empty = page.getByText('Your library has not added anything here yet.', { exact: false });
    const title = 'Free computer classes';
    const url = 'https://library.example/classes?day=tuesday&level=beginner';
    await visit(page, '/resources', 'Resources');
    await expect(empty).toBeVisible();

    await visit(page, '/', 'Sign in');
    const session = page.waitForResponse('**/api/auth/login');
    await login(page, 'admin_pottsboro');
    const { token } = await (await session).json();
    await page.getByRole('link', { name: 'Admin dashboard' }).click();
    await page.getByRole('tab', { name: 'Resources' }).click();
    await page.getByLabel('Notice').fill('Classes start on Tuesday.\nAsk at the front desk.');
    await button(page, 'Add a link').click();
    await page.getByLabel('Title').fill(title);
    await page.getByLabel('Description (optional)').fill('Tuesdays at 10 am in the meeting room');
    await page.getByLabel('Web address').fill('javascript:alert(document.domain)');
    await button(page, 'Save resources').click();
    await expect(page.getByText('Enter a full web address', { exact: false })).toBeVisible();
    await page.getByLabel('Web address').fill(url);
    await button(page, 'Save resources').click();
    await expect(page.getByText('Saved. Patrons see the new Resources page now.')).toBeVisible();

    // The same admin session cannot write to another library or skip the address check.
    const put = async (library: string, address: string) => (await page.request.put('/api/resources', {
        headers: { Authorization: `Bearer ${token}` },
        data: { library, notice: 'Planted', links: [{ title: 'Planted', description: '', url: address }] },
    })).status();
    expect(await put('Salem City, UT', url)).toBe(403);
    expect(await put('Pottsboro, TX', 'javascript:alert(1)')).toBe(400);
    await button(page, 'Sign out').click();
    await expect(page).toHaveURL('/');

    // A patron sees the change, and every request stays on the kiosk's own server.
    const hosts = new Set<string>();
    page.on('request', request => {
        const { protocol, host } = new URL(request.url());
        if (protocol.startsWith('http')) hosts.add(host);
    });
    await login(page, 'patron', 'test-patron');
    // Sign in has a Resources link too, so wait for Home.
    await expect(page).toHaveURL('/dashboard');
    await page.getByRole('link', { name: 'Resources' }).click();
    await expect(page.getByText('Classes start on Tuesday.', { exact: false })).toBeVisible();
    const link = page.getByRole('link', { name: title });
    await expect(link).toHaveAttribute('href', url);
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(await scan(page, 'QR code for ' + title)).toBe(url);
    expect([...hosts]).toEqual([new URL(page.url()).host]);
    await visit(page, '/account', 'patron');
    await button(page, 'Sign out').click();
    await expect(page).toHaveURL('/');

    await unlock(page, 'salem_city_ut');
    await visit(page, '/resources', 'Resources');
    await expect(page.getByText('Salem City, UT')).toBeVisible();
    await expect(empty).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);
}

/** Chat offers starter tasks. Choosing one fills the message box and sends nothing. */
export async function startFromTask(page: Page) {
    const editor = page.locator('textarea');
    const chips = page.getByRole('group', { name: 'Example questions' }).getByRole('button');
    const sent: string[] = [];
    page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/chat') sent.push(request.postData()!);
    });
    await page.addLocatorHandler(button(page, 'Skip tour'), skip => skip.click());
    await expect(chips).toHaveText(['Write a resume', 'Write an email or letter', 'Understand a document']);
    for (const { label, prompt, caution } of CHAT_STARTERS) {
        await button(page, label).click();
        await expect(editor).toBeFocused();
        await expect(editor).toHaveValue(prompt);
        await expect(page.getByText(caution, { exact: false })).toBeVisible();
        await expect(chips).toHaveCount(0);
        await editor.fill('');
        await expect(page.getByText(caution, { exact: false })).toHaveCount(0);
    }
    const [{ label, prompt, caution }] = CHAT_STARTERS;
    await button(page, label).click();
    expect(sent, 'Choosing a task sends nothing').toEqual([]);
    await button(page, 'Send message').click();
    await expect(page.getByText('Answer: café ☕ for ' + prompt, { exact: true })).toBeVisible();
    // Copy appears once the whole reply has arrived.
    await expect(button(page, 'Copy')).toBeVisible();
    await expect(page.getByText(caution, { exact: false })).toHaveCount(0);
    await expect(chips).toHaveCount(0);
    expect(sent.map(body => JSON.parse(body).messages)).toEqual([[{ role: 'user', content: prompt }]]);
}
