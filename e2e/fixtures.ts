import { jwtVerify } from 'jose';
import { expect, test as base, type Page } from '@playwright/test';

export const access = process.env.KIOSK_ACCESS_TOKEN!;
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

export const test = base.extend<{ expected: Set<string> }>({
    expected: [async ({ page, baseURL }, runTest) => {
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
        try {
            await runTest(expected);
            expect(errors).toEqual([]);
            expect([...expected]).toEqual([]);
        } finally {
            if (new URL(page.url()).origin === baseURL) await endVisit(page);
        }
    }, { auto: true }],
});

// Tests that end while signed in share a database with the next browser.
// Release their own session through the API and verify the token stopped working.
async function endVisit(page: Page) {
    const token = await page.evaluate(() => localStorage.getItem('kiosk_token'));
    if (!token) return;
    const headers = { Authorization: `Bearer ${token}` };
    expect((await page.request.post('/api/auth/logout', { headers })).status()).toBe(200);
    expect((await page.request.get('/api/auth/me', { headers })).status()).toBe(401);
}

export async function visit(page: Page, path: string, title: string) {
    expect((await page.goto(path))?.status()).toBe(200);
    await expect(page.locator('h1')).toHaveText(title);
    await expect(page.locator('h1')).toBeVisible();
}

export async function unlock(page: Page, slug = 'pottsboro_tx') {
    await visit(page, '/l/' + slug + '?access=' + access, 'Sign in');
    await expect(page).toHaveURL('/');
    const cookies = await page.context().cookies();
    expect(cookies.some(c => c.name === 'kiosk_library')).toBe(false);
    const cookie = cookies.find(c => c.name === 'kiosk_access')!;
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' });
    const key = new TextEncoder().encode(`kiosk_access:v2:${process.env.JWT_SECRET}:${access}`);
    const { payload } = await jwtVerify(cookie.value, key, { audience: 'kiosk_access', algorithms: ['HS256'] });
    expect(payload.slug).toBe(slug);
    expect(payload.exp! - payload.iat!).toBe(8 * 3600);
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

export async function register(page: Page, library: string, username: string, scoped = true) {
    await visit(page, '/signup', 'Create an account');
    const field = page.getByLabel('Your library');
    if (scoped) {
        await expect(field).toBeDisabled();
        await expect(field).toHaveValue(library);
    } else {
        await field.selectOption(library);
    }
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password', { exact: true }).fill('reader123');
    await page.getByLabel('Type the password again').fill('reader123');
    await page.getByLabel('Security question').selectOption({ index: 1 });
    await page.getByLabel('Your answer').fill('sunshine');
    await button(page, 'Create account').click();
}
