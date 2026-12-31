import { expect, test as base, type Page } from '@playwright/test';

export const access = process.env.KIOSK_ACCESS_TOKEN!;
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

export const test = base.extend<{ expected: Set<string> }>({
    expected: [async ({ page, baseURL }, use) => {
        const errors: string[] = [];
        const expected = new Set<string>();
        await page.addInitScript(() => {
            document.addEventListener('securitypolicyviolation', event => {
                console.error('CSP violation', event.violatedDirective);
            });
        });
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => {
            if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
                errors.push(message.text());
            }
        });
        page.on('response', response => {
            const url = new URL(response.url());
            if (url.origin !== baseURL) return;
            if (response.status() === 200 && response.request().resourceType() === 'document') {
                const headers = response.headers();
                if (headers['content-security-policy'] !== "frame-ancestors 'none'" ||
                    headers['x-content-type-options'] !== 'nosniff' ||
                    headers['referrer-policy'] !== 'strict-origin-when-cross-origin') {
                    errors.push('Missing security headers on ' + url.pathname);
                }
            }
            if (url.pathname.startsWith('/api/') && response.ok() && !response.headers()['cache-control']?.includes('no-store')) {
                errors.push('Missing no-store on ' + url.pathname);
            }
            if (response.status() < 400) return;
            const failure = response.status() + ' ' + url.pathname;
            if (!expected.delete(failure)) errors.push(failure);
        });
        await use(expected);
        expect(errors).toEqual([]);
        expect([...expected]).toEqual([]);
    }, { auto: true }],
});

export async function visit(page: Page, path: string, title: string) {
    expect((await page.goto(path))?.status()).toBe(200);
    await expect(page.locator('h1')).toHaveText(title);
    await expect(page.locator('h1')).toBeVisible();
}

export async function unlock(page: Page, slug = 'pottsboro_tx') {
    await visit(page, '/l/' + slug + '?access=' + access, 'Sign in');
    await expect(page).toHaveURL('/');
    expect(await page.context().cookies()).toContainEqual(expect.objectContaining({
        name: 'kiosk_library', value: slug,
    }));
}

export async function login(page: Page, username: string, password = 'test-admin') {
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await button(page, 'Sign in').click();
}

export async function guest(page: Page) {
    await unlock(page);
    await button(page, 'Continue as guest').click();
    await expect(page.locator('h1')).toHaveText('What would you like to do today?');
}
