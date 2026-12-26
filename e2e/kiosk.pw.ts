import { expect, type Page } from '@playwright/test';
import { editResources, startFromTask } from './resources';
import { jwtVerify } from 'jose';
import { access, button, login, test, unlock, visit } from './fixtures';
import { formattedReply, guest, listen, print } from './replies';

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
    await expect(page.getByText(/All guests at this library share 100 credits a week/)).toBeVisible();
    await visit(page, '/faqs', 'Questions and answers');
    await editResources(page);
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

test('Library admin', async ({ page }) => {
    // Sign in as Salem's guest first, to watch that account from outside Pottsboro.
    expect((await page.request.get('/l/salem_city_ut?access=' + access)).status()).toBe(200);
    const salem = await (await page.request.post('/api/auth/guest')).json();
    expect(salem.user).toMatchObject({ username: 'guest_salem_city_ut', library: 'Salem City, UT', credits: 100 });

    await unlock(page);
    await login(page, 'admin_pottsboro');
    await expect(page).toHaveURL('/dashboard');
    await visit(page, '/admin', 'Library admin');
    await expect(page.getByText('Pottsboro, TX', { exact: true })).toBeVisible();

    const token = await page.evaluate(() => localStorage.getItem('kiosk_token'));
    const headers = { Authorization: 'Bearer ' + token };
    const accounts = await page.request.get('/api/admin/accounts', { headers });
    expect(accounts.status()).toBe(200);
    const libraries = (await accounts.json()).users.map((user: { library: string }) => user.library);
    expect([...new Set(libraries)]).toEqual(['Pottsboro, TX']);

    // Soft checks, so one run reports every wrong status.
    const users = await page.request.get('/api/admin/users', { headers });
    expect.soft(users.status(), 'GET /api/admin/users').toBe(404);
    const credits = await page.request.patch('/api/admin/credits', {
        headers, data: { userId: salem.user.id, credits: 0 },
    });
    expect.soft(credits.status(), 'PATCH /api/admin/credits').toBe(404);
    const transfer = await page.request.post('/api/admin/credit-pool', {
        headers, data: { userId: salem.user.id, amount: 10 },
    });
    expect.soft(transfer.status(), 'POST /api/admin/credit-pool for Salem').toBe(403);
    const after = await page.request.get('/api/auth/me', { headers: { Authorization: 'Bearer ' + salem.token } });
    expect((await after.json()).user.credits, 'Salem guest credits').toBe(100);

    const row = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'patron', exact: true }) });
    await expect(row.getByRole('cell', { name: '100', exact: true })).toBeVisible();
    await expect(page.getByText('1750 of 1750', { exact: true })).toBeVisible();
    await row.getByRole('button', { name: 'Give credits' }).click();
    const dialog = page.getByRole('dialog', { name: 'Give credits to patron' });
    await dialog.getByLabel('How many credits').fill('25');
    await dialog.getByRole('button', { name: 'Give credits' }).click();
    await expect(page.getByText('patron got 25 credits.', { exact: true })).toBeVisible();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(row.getByRole('cell', { name: '125', exact: true })).toBeVisible();
    await expect(page.getByText('1725 of 1750', { exact: true })).toBeVisible();
});

const guestRow = (page: Page) => page.getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: 'Guests at this library', exact: true }) });

async function openLibraryAdmin(page: Page) {
    await unlock(page);
    await login(page, 'admin_pottsboro');
    await expect(page).toHaveURL('/dashboard');
    await visit(page, '/admin', 'Library admin');
    await expect(page.getByText('Pottsboro, TX', { exact: true })).toBeVisible();
}

test('Library admin confirms before pausing guest use', async ({ page }) => {
    await openLibraryAdmin(page);
    const { token } = await (await page.request.post('/api/auth/guest')).json();
    const guestChat = async () => (await page.request.post('/api/chat', {
        headers: { Authorization: 'Bearer ' + token },
        data: { messages: [{ role: 'user', content: 'Hello' }] },
    })).status();
    const row = guestRow(page);
    const dialog = page.getByRole('dialog', { name: 'Pause guest use?' });
    await expect(page.getByText('guest_pottsboro_tx')).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Suspend' })).toHaveCount(0);

    await row.getByRole('button', { name: 'Pause guest use' }).click();
    await expect(dialog).toContainText('Every guest at this library will be stopped right away');
    expect(await guestChat(), 'guest chat before confirming').toBe(200);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(row.getByText('Approved', { exact: true })).toBeVisible();
    expect(await guestChat(), 'guest chat after canceling').toBe(200);

    await row.getByRole('button', { name: 'Pause guest use' }).click();
    await dialog.getByRole('button', { name: 'Pause guest use' }).click();
    await expect(page.getByText('Guest use is paused.', { exact: true })).toBeVisible();
    await expect(row.getByText('Paused', { exact: true })).toBeVisible();
    expect(await guestChat(), 'guest chat while paused').toBe(403);

    await row.getByRole('button', { name: 'Resume guest use' }).click();
    await expect(row.getByText('Approved', { exact: true })).toBeVisible();
    expect(await guestChat(), 'guest chat after resuming').toBe(200);
});

test('All libraries', async ({ page }) => {
    await unlock(page);
    await login(page, 'superadmin');
    await expect(page).toHaveURL('/dashboard');
    await visit(page, '/admin/superadmin', 'All libraries');
    await expect(page.getByText('Pottsboro, TX', { exact: false }).first()).toBeVisible();
});

for (const [mode, title] of [
    ['code', 'What would you like to build?'],
    ['chat', 'What would you like to ask?'],
]) {
    test(mode + ' preserves split SSE lines', async ({ page, expected }) => {
        await guest(page);
        await visit(page, '/' + mode, title);
        if (mode === 'chat') await startFromTask(page);
        const editor = page.locator('textarea');
        const spoken = await listen(page);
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
        const replies = ['Answer ready', 'Answer ready'];
        await expect.poll(() => spoken).toEqual(replies);
        if (mode === 'chat') {
            await formattedReply(page);
            await expect.poll(() => spoken).toEqual([...replies, 'Answer ready']);
        }
    });
}

const TOOLS = {
    image: ['What should the picture show?', 'A calm lake', 'A blue lake'],
    music: ['What should your song sound like?', '90s hip hop', 'Piano melody'],
    video: ['What should happen in your clip?', 'A drone shot', 'Blue sky'],
    code: ['What would you like to build?', 'Write a Python function', 'Explain loops'],
};
type Tool = keyof typeof TOOLS;

async function make(page: Page, tool: Tool, prompt = TOOLS[tool][2]) {
    await page.getByPlaceholder(TOOLS[tool][1]).fill(prompt);
    await button(page, tool === 'code' ? 'Send message' : 'Make ' + tool).click();
}

async function expectMedia(page: Page, tool: Tool) {
    const result = tool === 'image' ? page.getByAltText('Image of: A blue lake')
        : page.locator(tool === 'music' ? 'audio' : 'video');
    await expect(result).toBeVisible({ timeout: 12000 });
    await expect.poll(() => result.evaluate(element => element instanceof HTMLImageElement
        ? element.naturalWidth : (element as HTMLMediaElement).duration)).toBeGreaterThan(0);
}

async function guestApi(page: Page) {
    const token = await page.evaluate(() => localStorage.getItem('kiosk_token'));
    const headers = { Authorization: 'Bearer ' + token };
    return {
        credits: async () => (await (await page.request.get('/api/auth/me', { headers })).json()).user.credits as number,
        post: async (path: string, data: object) =>
            expect((await page.request.post(path, { headers, data })).status(), 'POST ' + path).toBe(200),
    };
}

test('guest generates music', async ({ page }) => {
    await guest(page);
    await visit(page, '/music', TOOLS.music[0]);
    await make(page, 'music');
    await expectMedia(page, 'music');
});

test('guest generates one video per visit', async ({ page, expected }) => {
    test.setTimeout(45_000);
    await guest(page);
    await visit(page, '/video', TOOLS.video[0]);
    await expect(page.getByText('Guests can make 1 per visit.')).toBeVisible();

    // A clip that the provider refuses does not use up the visit.
    await make(page, 'video', 'Refused sky');
    await expect(page.getByText(/Clip refused\./)).toBeVisible({ timeout: 12000 });

    // Leaving while the clip is being made does not lose it.
    await make(page, 'video');
    await expect(page.getByText('Your clip is in the queue.')).toBeVisible();
    await visit(page, '/chat', 'What would you like to ask?');
    await page.goto('/video');
    await expectMedia(page, 'video');

    const { credits } = await guestApi(page);
    const before = await credits();
    expected.add('429 /api/video');
    await make(page, 'video');
    await expect(page.getByText('Each guest visit includes 1 video', { exact: true })).toBeVisible();
    await expect(page.getByText(/try again/)).toHaveCount(0);
    await expect(page.locator('video')).toBeVisible();
    expect(await credits(), 'credits after a refused second video').toBe(before);

    // Reloading is the same visit. Ending the session starts a new one.
    await page.reload();
    expected.add('429 /api/video');
    await make(page, 'video');
    await expect(page.getByText('Each guest visit includes 1 video', { exact: true })).toBeVisible();
    await button(page, 'End session').click();
    await expect(page).toHaveURL('/');
    await guest(page);
    await visit(page, '/video', TOOLS.video[0]);
    await make(page, 'video');
    await expectMedia(page, 'video');
    expect(await credits(), 'credits after the next guest makes a video').toBe(before - 15);
});

test('guest generates image, runs out of credits and gets more from a librarian', async ({ page, browser, expected }) => {
    test.setTimeout(45_000);
    await guest(page);
    await visit(page, '/image', TOOLS.image[0]);
    await make(page, 'image');
    await expectMedia(page, 'image');
    const { text, pages } = await print(page, button(page, 'Print'), async () => {
        await expect(page.locator('img:visible')).toHaveCount(1);
        await expect(page.locator('.lk-print img')).toBeVisible();
    });
    expect(text).toBe('Made with AI. Check important facts.');
    expect(pages).toBe(1);

    // Spend the rest of the library's guest credits through the same paid routes.
    const { credits, post } = await guestApi(page);
    const songs = Math.floor(await credits() / 5);
    if (songs) await post('/api/music', { prompt: 'Piano melody', duration: songs * 10 });
    while (await credits()) await post('/api/image', { prompt: 'A blue lake' });

    const message = "This library's guest credits are used up until Monday. Chat is still free. A librarian can add more.";
    for (const tool of ['code', 'music', 'video', 'image'] as const) {
        await page.goto('/' + tool);
        expected.add('402 /api/' + tool);
        await make(page, tool);
        await expect(page.getByText(message, { exact: true })).toBeVisible();
        await expect(page.getByText(/try again/)).toHaveCount(0);
    }
    await visit(page, '/chat', 'What would you like to ask?');
    await page.locator('textarea').fill('Reading list');
    await button(page, 'Send message').click();
    await expect(page.getByText('Answer: café ☕ for Reading list', { exact: true })).toBeVisible();

    const librarian = await (await browser.newContext()).newPage();
    await openLibraryAdmin(librarian);
    const row = guestRow(librarian);
    await expect(row.getByRole('cell').nth(1)).toHaveText('0');
    await row.getByRole('button', { name: 'Give credits' }).click();
    const dialog = librarian.getByRole('dialog', { name: 'Give credits to Guests at this library' });
    await dialog.getByLabel('How many credits').fill('10');
    await dialog.getByRole('button', { name: 'Give credits' }).click();
    await expect(librarian.getByText('Guests at this library got 10 credits.', { exact: true })).toBeVisible();
    await librarian.context().close();

    await page.goto('/image');
    await make(page, 'image');
    await expectMedia(page, 'image');
    expect(await credits()).toBe(9);
});
