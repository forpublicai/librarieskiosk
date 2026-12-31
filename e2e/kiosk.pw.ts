import { expect, type Locator } from '@playwright/test';
import { editResources, startFromTask } from './resources';
import { access, button, guest as signInAsGuest, login, register, test, unlock, visit } from './fixtures';
import { formattedReply, guest, listen, print } from './replies';

async function expectAiNote(container: Locator) {
    const note = container.getByText('AI can make mistakes. Check important facts.', { exact: true });
    await expect(note).toBeVisible();
    await expect(note).toBeInViewport({ ratio: 1 });
}

test('gate rejects missing, wrong, forged and tampered credentials', async ({ page, context, baseURL, expected }) => {
    const health = await context.request.get('/api/health', { maxRedirects: 0 });
    expect(health.status()).toBe(200);
    expect(health.headers()['cache-control']).toBe('no-store');
    expect(await health.json()).toEqual({
        ok: true, checks: { db: 'ok', nanogpt: 'ok', storage: 'disabled' },
    });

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
    await visit(page, '/resources', 'Resources');
    const [header, body, signature] = cookie.value.split('.');
    const changed = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
    await context.addCookies([{ ...cookie, value: [header, body, changed].join('.') }]);
    expected.add('403 /resources');
    expect((await page.goto('/resources'))?.status()).toBe(403);
});

test('help pages', async ({ page }) => {
    await unlock(page);
    expect(await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts].some(font => /lato/i.test(font.family) && font.status === 'loaded');
    })).toBe(true);
    await visit(page, '/getting-started', 'Welcome to the Public AI kiosk');
    await visit(page, '/faqs', 'Questions and answers');
    await editResources(page);
});

test('signup works at the default one-session limit', async ({ page }) => {
    await visit(page, '/?access=' + access, 'Sign in');
    const authPosts: string[] = [];
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (request.method() === 'POST' && path.startsWith('/api/auth/')) authPosts.push(path);
    });
    await register(page, 'Salem City, UT', 'salemreader', false);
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
    await unlock(page, 'public_ai');
    await login(page, 'superadmin', process.env.SUPER_ADMIN_PASSWORD!);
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
    await button(page, 'Skip tour').click();
    await page.getByPlaceholder('Ask anything…').fill('Reading list');
    await button(page, 'Send message').click();
    await expect(button(page, 'Reading list')).toBeVisible();
    await page.reload();
    await button(page, 'Reading list').click();
    await expect(page.getByText('Answer: café ☕ for Reading list', { exact: true })).toBeVisible();
    // An example in an AI answer must survive a save and not block the next question.
    const editor = page.locator('#lk-composer');
    await editor.fill('Show a test card');
    const saved = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().includes('/api/conversations/'));
    await editor.press('Enter');
    expect((await saved).ok()).toBe(true);
    await page.reload();
    await button(page, 'Reading list').click();
    await expect(page.getByText('4111 1111 1111 1111', { exact: false })).toBeVisible();
    await editor.fill('Explain the example');
    await editor.press('Enter');
    await expect(page.getByText('Answer: café ☕ for Explain the example')).toBeVisible();

    await expect(button(page, 'Send message')).toBeVisible();
    await page.route('**/api/conversations/*', route => route.abort(), { times: 1 });
    await editor.fill('One more question');
    await editor.press('Enter');
    await expect(page.getByRole('alert').filter({ hasText: 'We couldn’t save this chat.' })).toBeVisible();

    // A declined first question still titles the chat once a later reply is saved.
    await button(page, 'Start a new chat').click();
    expected.add('500 /api/chat');
    await editor.fill('Rejected prompt');
    await editor.press('Enter');
    await expect(page.getByText(/Prompt declined/)).toBeVisible();
    await editor.fill('Bus times');
    await editor.press('Enter');
    await expect(button(page, 'Rejected prompt')).toBeVisible();
    await page.reload();
    await button(page, 'Rejected prompt').click();
    await expect(page.locator('.lk-msg--user')).toHaveText(['Rejected prompt', 'Bus times']);
    await expect(page.getByText('Answer: café ☕ for Bus times')).toBeVisible();
    await visit(page, '/account', 'patron');
    await button(page, 'Sign out').click();
    await expect(page).toHaveURL('/');
});

test('Library admin', async ({ page }) => {
    expect((await page.request.get('/?access=' + access)).status()).toBe(200);
    const legacy = await (await page.request.post('/api/auth/guest')).json();
    expect(legacy.user).toMatchObject({ username: 'guest', role: 'GUEST', library: 'Guest' });
    expect(legacy.token).toBeTruthy();

    // Sign in as Salem's guest, to watch that account from outside Pottsboro.
    expect((await page.request.get('/l/salem_city_ut?access=' + access)).status()).toBe(200);
    const salem = await (await page.request.post('/api/auth/guest')).json();
    expect(salem.user).toMatchObject({ username: 'guest_salem_city_ut', role: 'GUEST', library: 'Salem City, UT', credits: 100 });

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

test('All libraries', async ({ page }) => {
    await unlock(page);
    await login(page, 'superadmin', process.env.SUPER_ADMIN_PASSWORD!);
    await expect(page).toHaveURL('/dashboard');
    await visit(page, '/admin/superadmin', 'All libraries');
    const token = await page.evaluate(() => localStorage.getItem('kiosk_token'));
    const headers = { Authorization: 'Bearer ' + token };
    const { user } = await (await page.request.get('/api/auth/me', { headers })).json();
    expect(user.role).toBe('SUPER_ADMIN');
    expect((await page.request.patch('/api/admin/accounts', {
        headers, data: { userId: user.id, status: 'PENDING' },
    })).status()).toBe(403);
    await expect(page.getByText('Pottsboro, TX', { exact: false }).first()).toBeVisible();
});

for (const [mode, title] of [
    ['code', 'What would you like to build?'],
    ['chat', 'What would you like to ask?'],
]) {
    test(mode + ' preserves split SSE lines', async ({ page, expected }) => {
        await signInAsGuest(page);
        await visit(page, '/' + mode, title);
        await button(page, 'Skip tour').click();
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
        await expectAiNote(page.locator('.lk-composer-wrap'));
        if (mode === 'chat') {
            await formattedReply(page);
            await expect.poll(() => spoken).toEqual([...replies, 'Answer ready']);
        }

        // A request limit can stop the draft before the privacy check runs.
        expected.add('429 /api/' + mode);
        await page.route('**/api/' + mode, route => route.fulfill({
            status: 429, json: { error: 'Too many requests. Please try again in a minute.' },
        }), { times: 1 });
        await editor.fill('Unchecked draft');
        await editor.press('Enter');
        await expect(page.getByRole('alert').filter({ hasText: 'Too many requests' })).toBeVisible();
        await expect(editor).toHaveValue('Unchecked draft');
        await expect(page.locator('.lk-thread')).not.toContainText('Unchecked draft');

        // Until accepted, a guest draft belongs only in the editor.
        const confirm = button(page, 'Send anyway');
        const edit = button(page, 'Edit');
        const flagged = async (draft: string) => {
            expected.add('422 /api/' + mode);
            await editor.fill(draft);
            await editor.press('Enter');
            await expect(edit).toBeFocused();
            await expect(editor).toHaveValue(draft);
            await expect(page.locator('.lk-thread')).not.toContainText(draft);
            const stored = await page.evaluate(value => JSON.stringify([localStorage, sessionStorage]).includes(value), draft);
            expect(stored, 'a flagged draft must stay out of browser storage').toBe(false);
        };
        await flagged('Edit my resume');
        await expect(edit).toHaveAccessibleDescription(/personal details/);
        await expect(confirm).toHaveAccessibleDescription(/personal details/);
        await editor.fill('Edit my resume again');
        await expect(confirm).toHaveCount(0);
        expected.add('422 /api/' + mode);
        await editor.press('Enter');
        await expect(page.locator('.lk-spinner')).toBeVisible();
        await expect(button(page, 'Print').last()).toBeVisible();
        await confirm.press('Enter');
        await expect(page.getByText('Answer: café ☕ for Edit my resume again', { exact: true })).toBeVisible();
        await expect(editor).toBeFocused();

        // Confirmation applies only to the last request.
        await flagged('Test government ID');
        await expect(edit).toHaveAccessibleDescription(/last 4 digits/);
        await expect(confirm).toHaveCount(0);
        await edit.press('Enter');
        await expect(editor).toBeFocused();

        if (mode === 'chat') {
            await button(page, 'Learning guide').click();
            await button(page, "I'm new to technology and AI tools").click();
            const question = page.getByLabel('Ask your own question');
            await expectAiNote(page.locator('.lk-guide__form'));
            expected.add('422 /api/guide');
            await question.fill('I live at 123 Maple Way. Where is the bus stop?');
            await question.press('Enter');
            await confirm.click();
            await expect(page.getByText('Guide reply.', { exact: true })).toBeVisible();
            await expect(question).toHaveValue('');
        }
    });
}

for (const [mode, title, prompt, placeholder, tag] of [
    ['image', 'What should the picture show?', 'A blue lake', 'A calm lake', 'img'],
    ['music', 'What should your song sound like?', 'Piano melody', '90s hip hop', 'audio'],
    ['video', 'What should happen in your clip?', 'Blue sky', 'A drone shot', 'video'],
]) {
    test('guest generates ' + mode, async ({ page, expected }) => {
        await guest(page);
        await visit(page, '/' + mode, title);
        await expectAiNote(page.locator('.lk-composer-wrap'));
        await page.getByPlaceholder(placeholder).fill(prompt);
        await button(page, 'Make ' + mode).click();
        const result = tag === 'img' ? page.getByAltText('Image of: ' + prompt) : page.locator(tag);
        await expect(result).toBeVisible({ timeout: 12000 });
        await expect.poll(() => result.evaluate(element => element instanceof HTMLImageElement
            ? element.naturalWidth : (element as HTMLMediaElement).duration)).toBeGreaterThan(0);
        if (mode === 'image') {
            const { text, pages } = await print(page, button(page, 'Print'), async () => {
                await expect(page.locator('img:visible')).toHaveCount(1);
                await expect(page.locator('.lk-print img')).toBeVisible();
            });
            expect(text).toBe('Made with AI. Check important facts.');
            expect(pages).toBe(1);
        }
        expected.add('422 /api/' + mode);
        await page.getByPlaceholder(placeholder).fill('Test government ID');
        await button(page, 'Make ' + mode).click();
        await expect(page.locator('.lk-msg--user')).toHaveText('Test government ID');
        await expect(result).toBeHidden();
        await expect(button(page, 'Edit')).toBeVisible();
        await expect(result).toBeHidden();
        await button(page, 'Edit').click();
        await button(page, prompt).click();
        await expect(result).toBeVisible();
        await expect(page.locator('.lk-msg--user')).toHaveText(prompt);

        if (mode === 'music') {
            await page.setViewportSize({ width: 1280, height: 720 });
            await page.getByPlaceholder(placeholder).fill(prompt);
            await button(page, 'Add your own words').click();
            const words = page.getByLabel('Your words (optional)');
            await words.fill('Edit my resume in rhyme');
            expected.add('422 /api/music');
            await button(page, 'Make music').click();
            await expect(page.locator('.lk-privacy')).toBeInViewport({ ratio: 1 });
            await expect(button(page, 'Edit')).toBeInViewport({ ratio: 1 });
            await expect(button(page, 'Send anyway')).toBeInViewport({ ratio: 1 });
            await expect(page.getByPlaceholder(placeholder)).toBeInViewport({ ratio: 1 });
            await expect(button(page, 'Make music')).toBeInViewport({ ratio: 1 });
            await expectAiNote(page.locator('.lk-composer-wrap'));
            await button(page, 'Edit').click();
            await expect(words).toBeFocused();
            expected.add('422 /api/music');
            await button(page, 'Make music').click();
            await expect(button(page, 'Send anyway')).toBeVisible();
            await words.fill('My new chorus');
            await expect(button(page, 'Send anyway')).toHaveCount(0);
            await expect(button(page, 'Edit')).toHaveCount(0);
        }
    });
}

test('parallel credit decisions pay once and an unfunded request stays pending', async ({ page }) => {
    await unlock(page, 'tremonton_ut');
    const api = page.request;
    const guest = await (await api.post('/api/auth/guest')).json();
    const refused = await api.post('/api/credit-requests', {
        headers: { Authorization: 'Bearer ' + guest.token }, data: { amount: 25 },
    });
    expect(refused.status()).toBe(403);
    const signup = page.waitForResponse('**/api/auth/signup').then(response => response.json());
    await register(page, 'Tremonton, UT', 'creditreader');
    const patron = await signup;
    expect(patron.user).toMatchObject({ role: 'PATRON', credits: 100 });
    const patronHeaders = { Authorization: 'Bearer ' + patron.token };
    const admin = await (await api.post('/api/auth/login', {
        data: { username: 'admin_tremonton', password: process.env.ADMIN_PASSWORD_TREMONTON_UT },
    })).json();
    const headers = { Authorization: 'Bearer ' + admin.token };
    const requestCredits = async () => {
        const response = await api.post('/api/credit-requests', { headers: patronHeaders, data: { amount: 25 } });
        expect(response.status()).toBe(201);
        return (await response.json()).request.id;
    };
    const decide = (requestId: string) => api.patch('/api/admin/credit-requests', {
        headers, data: { requestId, action: 'APPROVED' },
    });
    const grant = (amount: number, expectedPool?: number) => api.post('/api/admin/credit-pool', {
        headers, data: { userId: patron.user.id, amount, expectedPool },
    });
    const id = await requestCredits();
    const approvals = await Promise.all([decide(id), decide(id)]);
    expect(approvals.map(r => r.status()).sort()).toEqual([200, 409]);
    const clicks = await Promise.all([grant(5, 1725), grant(5, 1725)]);
    expect(clicks.map(r => r.status()).sort()).toEqual([200, 409]);
    const grants = await Promise.all([grant(1710), grant(1710)]);
    expect(grants.map(r => r.status()).sort()).toEqual([200, 400]);
    const pending = await requestCredits();
    expect((await decide(pending)).status()).toBe(400);
    const requests = await (await api.get('/api/admin/credit-requests', { headers })).json();
    expect(requests.requests).toMatchObject([{ id: pending, status: 'PENDING' }]);
    const pool = await (await api.get('/api/admin/credit-pool', { headers })).json();
    expect(pool.library.poolRemaining).toBe(10);
    const profile = await (await api.get('/api/auth/me', { headers: patronHeaders })).json();
    expect(profile.user.credits).toBe(1840);
});

test('deleting an account clears the current tab and permits a new visit', async ({ page }) => {
    await unlock(page, 'sussex_county_nj');
    await register(page, 'Sussex County, NJ', 'temporaryreader');
    await expect(page.locator('h1')).toHaveText('Your account is waiting for approval');
    await visit(page, '/account', 'temporaryreader');
    await page.getByRole('tab', { name: 'Delete account' }).click();
    await page.getByLabel('Current password').fill('reader123');
    await page.getByLabel('Your security answer').fill('sunshine');
    await page.getByLabel('Type “delete my account” to confirm').fill('delete my account');
    await page.evaluate(() => sessionStorage.setItem('mediaUrlCache:v1:old', 'cached'));
    await button(page, 'Delete my account').click();
    await expect(page).toHaveURL('/');
    await expect(page.locator('h1')).toHaveText('Sign in');
    expect(await page.evaluate(() => localStorage.getItem('kiosk_token'))).toBeNull();
    expect(await page.evaluate(() => sessionStorage.getItem('mediaUrlCache:v1:old'))).toBeNull();
    await button(page, 'Continue as guest').click();
    await expect(page.locator('h1')).toHaveText('What would you like to do today?');
});
