import { expect, test as base, type Page } from '@playwright/test';
import { jwtVerify } from 'jose';

const access = process.env.KIOSK_ACCESS_TOKEN!;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

const test = base.extend<{ expected: Set<string> }>({
    expected: [async ({ page, baseURL }, use) => {
        const errors: string[] = [];
        const expected = new Set<string>();
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => {
            if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
                errors.push(message.text());
            }
        });
        page.on('response', response => {
            const url = new URL(response.url());
            if (url.origin !== baseURL || response.status() < 400) return;
            const failure = response.status() + ' ' + url.pathname;
            if (!expected.delete(failure)) errors.push(failure);
        });
        await use(expected);
        expect(errors).toEqual([]);
        expect([...expected]).toEqual([]);
    }, { auto: true }],
});

async function visit(page: Page, path: string, title: string) {
    expect((await page.goto(path))?.status()).toBe(200);
    await expect(page.locator('h1')).toHaveText(title);
    await expect(page.locator('h1')).toBeVisible();
}

async function unlock(page: Page) {
    await visit(page, '/l/pottsboro_tx?access=' + access, 'Sign in');
    await expect(page).toHaveURL('/');
    expect(await page.context().cookies()).toContainEqual(expect.objectContaining({
        name: 'kiosk_library', value: 'pottsboro_tx',
    }));
}

async function login(page: Page, username: string, password = 'test-admin') {
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await button(page, 'Sign in').click();
}

async function guest(page: Page) {
    await unlock(page);
    await button(page, 'Continue as guest').click();
    await expect(page.locator('h1')).toHaveText('What would you like to do today?');
}

test('gate rejects missing, wrong, forged and tampered credentials', async ({ page, context, baseURL, expected }) => {
    for (const path of ['/', '/?access=wrong', '/chat']) {
        if (path === '/chat') await context.addCookies([{ url: baseURL!, name: 'kiosk_access', value: 'true' }]);
        const refusal = '403 ' + path.split('?')[0];
        expected.add(refusal);
        const status = (await page.goto(path))?.status();
        // Report a wrong status once, without a second failure in fixture teardown.
        if (status !== 403) expected.delete(refusal);
        const claim = path === '/chat' ? `forged kiosk cookie on /chat returned HTTP ${status}` : undefined;
        expect(status, claim).toBe(403);
        await expect(page.locator('h1')).toHaveText('Access Restricted');
    }
    const redirect = page.waitForResponse(response => response.url().includes('?access=' + access));
    await unlock(page);
    expect((await redirect).status()).toBe(307);
    expect(new URL((await redirect).headers().location, baseURL).href).toBe(baseURL + '/l/pottsboro_tx');
    const cookie = (await context.cookies()).find(c => c.name === 'kiosk_access')!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    const key = new TextEncoder().encode('kiosk_access:v1:' + access);
    const { payload } = await jwtVerify(cookie.value, key, { audience: 'kiosk_access', algorithms: ['HS256'] });
    expect(payload.exp! - payload.iat!).toBe(8 * 3600);
    await visit(page, '/resources', 'Resources');
    const [header, body, signature] = cookie.value.split('.');
    const changed = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
    await context.addCookies([{ ...cookie, value: [header, body, changed].join('.') }]);
    expected.add('403 /resources');
    expect((await page.goto('/resources'))?.status()).toBe(403);
});

test('help pages', async ({ page }) => {
    await unlock(page);
    await visit(page, '/getting-started', 'Welcome to the Public AI kiosk');
    await visit(page, '/faqs', 'Questions and answers');
});

async function register(page: Page, library: string, username: string) {
    await visit(page, '/signup', 'Create an account');
    await page.getByLabel('Your library').selectOption(library);
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password', { exact: true }).fill('reader123');
    await page.getByLabel('Type the password again').fill('reader123');
    await page.getByLabel('Security question').selectOption({ index: 1 });
    await page.getByLabel('Your answer').fill('sunshine');
    await button(page, 'Create account').click();
}

test('signup works at the default one-session limit', async ({ page }) => {
    await unlock(page);
    const authPosts: string[] = [];
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (request.method() === 'POST' && path.startsWith('/api/auth/')) authPosts.push(path);
    });
    await register(page, 'Salem City, UT', 'salemreader');
    await expect(page.locator('h1')).toHaveText('Your account is waiting for approval');
    expect(authPosts).toEqual(['/api/auth/signup']);
    await page.reload();
    await expect(page.locator('h1')).toHaveText('Your account is waiting for approval');
    await button(page, 'Sign out').click();
    await expect(page).toHaveURL('/');
    await login(page, 'salemreader', 'reader123');
    await expect(page.locator('h1')).toHaveText('Your account is waiting for approval');
});

test('change library capacity, register and reset password', async ({ page }) => {
    await unlock(page);
    await login(page, 'superadmin');
    await expect(page).toHaveURL('/dashboard');
    await visit(page, '/admin/superadmin', 'All libraries');
    const capacity = page.getByLabel('Kiosks at once for Public AI');
    await capacity.fill('2');
    // The button changes to "Saving…" before the new capacity is committed.
    const saved = page.waitForResponse(response =>
        response.request().method() === 'PATCH' && new URL(response.url()).pathname === '/api/admin/superadmin/overview');
    await button(page, 'Save').click();
    expect((await saved).status()).toBe(200);
    await expect(button(page, 'Save')).toHaveCount(0);
    await page.reload();
    await expect(capacity).toHaveValue('2');
    await button(page, 'Sign out').click();
    await expect(page).toHaveURL('/');
    await register(page, 'Public AI', 'newreader');
    await expect(page.locator('h1')).toHaveText('Your account is waiting for approval');
    await button(page, 'Sign out').click();
    await expect(page).toHaveURL('/');
    await visit(page, '/forgot-password', 'Reset your password');
    await page.getByLabel('Username').fill('newreader');
    await button(page, 'Continue').click();
    await page.getByLabel('Your answer').fill('sunshine');
    await page.getByLabel('New password', { exact: true }).fill('reader456');
    await page.getByLabel('Type the new password again').fill('reader456');
    await button(page, 'Reset password').click();
    await expect(page.getByText('Your password is reset')).toBeVisible();
    await button(page, 'Go to sign in').click();
    await login(page, 'newreader', 'reader456');
    await expect(page.locator('h1')).toHaveText('Your account is waiting for approval');
});

test('patron can recover from failed login and open account', async ({ page, expected }) => {
    await unlock(page);
    expected.add('401 /api/auth/login');
    await login(page, 'patron', 'wrong');
    await expect(page.getByText('Invalid username or password')).toBeVisible();
    await login(page, 'patron', 'test-patron');
    await expect(page.locator('h1')).toHaveText('Hi patron, what would you like to do today?');
    await visit(page, '/chat', 'What would you like to ask?');
    await page.getByPlaceholder('Ask anything…').fill('Reading list');
    await button(page, 'Send message').click();
    await expect(button(page, 'Reading list')).toBeVisible();
    await page.reload();
    await button(page, 'Reading list').click();
    await expect(page.getByText('Answer: café ☕ for Reading list', { exact: true })).toBeVisible();
    await visit(page, '/account', 'patron');
    await button(page, 'Sign out').click();
    await expect(page).toHaveURL('/');
});

for (const [user, path, title] of [
    ['admin_pottsboro', '/admin', 'Library admin'],
    ['superadmin', '/admin/superadmin', 'All libraries'],
]) {
    test(title, async ({ page }) => {
        await unlock(page);
        await login(page, user);
        await expect(page).toHaveURL('/dashboard');
        await visit(page, path, title);
        await expect(page.getByText('Pottsboro, TX', { exact: false }).first()).toBeVisible();
    });
}

for (const [mode, title] of [
    ['code', 'What would you like to build?'],
    ['chat', 'What would you like to ask?'],
]) {
    test(mode + ' preserves split SSE lines', async ({ page, expected }) => {
        await guest(page);
        await visit(page, '/' + mode, title);
        const editor = page.locator('textarea');
        if (mode === 'chat') {
            expected.add('500 /api/chat');
            await editor.fill('Rejected prompt');
            await button(page, 'Send message').click();
            await expect(page.getByText(/Prompt declined/)).toBeVisible();
        }
        await editor.fill('Explain loops');
        await button(page, 'Send message').click();
        await expect(page.getByText('Answer: café ☕ for Explain loops', { exact: true })).toBeVisible();
        await editor.fill('Give an example');
        await editor.press('Enter');
        await expect(page.getByText('Answer: café ☕ for Give an example', { exact: true })).toBeVisible();
    });
}

for (const [mode, title, prompt, placeholder, tag] of [
    ['image', 'What should the picture show?', 'A blue lake', 'A calm lake', 'img'],
    ['music', 'What should your song sound like?', 'Piano melody', '90s hip hop', 'audio'],
    ['video', 'What should happen in your clip?', 'Blue sky', 'A drone shot', 'video'],
]) {
    test('guest generates ' + mode, async ({ page }) => {
        await guest(page);
        await visit(page, '/' + mode, title);
        await page.getByPlaceholder(placeholder).fill(prompt);
        await button(page, 'Make ' + mode).click();
        const result = tag === 'img' ? page.getByAltText('Image of: ' + prompt) : page.locator(tag);
        await expect(result).toBeVisible({ timeout: 12000 });
        await expect.poll(() => result.evaluate(element => element instanceof HTMLImageElement
            ? element.naturalWidth : (element as HTMLMediaElement).duration)).toBeGreaterThan(0);
    });
}
