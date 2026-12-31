import { expect, type Page } from '@playwright/test';
import { PrismaPg } from '@prisma/adapter-pg';
import { SignJWT } from 'jose';
import { access, button, login, register, test, unlock, visit } from './fixtures';

async function continueAsGuest(page: Page) {
    const response = page.waitForResponse('**/api/auth/guest');
    await button(page, 'Continue as guest').click();
    await expect(page.locator('h1')).toHaveText('What would you like to do today?');
    return (await (await response).json()).user;
}

test('production without either token setting refuses kiosk access', async ({ page }) => {
    const response = await page.goto(`http://localhost:${process.env.UNCONFIGURED_PORT}/?access=${access}`);
    expect(response?.status()).toBe(503);
    await expect(page.locator('body')).toContainText('Kiosk access is not configured');
});

test('library tokens stay scoped and an unknown library clears access', async ({ page, context, expected }) => {
    expected.add('403 /l/salem_city_ut');
    expect((await page.goto('/l/salem_city_ut?access=local-branch-device'))?.status()).toBe(403);
    await visit(page, '/l/pottsboro_tx?access=local-branch-device', 'Sign in');
    expect((await (await page.request.get('/api/resources')).json()).library).toBe('Pottsboro, TX');
    expected.add('404 /l/unknown');
    expect((await page.goto('/l/unknown?access=' + access))?.status()).toBe(404);
    expect((await context.cookies()).some(c => c.name === 'kiosk_access')).toBe(false);
    expect((await page.request.get('/')).status()).toBe(403);
});

test('an existing signed v1 cookie keeps the kiosk open without trusting an unsigned library', async ({ page, context, baseURL }) => {
    const value = await new SignJWT({})
        .setProtectedHeader({ alg: 'HS256' })
        .setAudience('kiosk_access')
        .setIssuedAt()
        .setExpirationTime('8h')
        .sign(new TextEncoder().encode('kiosk_access:v1:' + access));
    await context.addCookies([
        { url: baseURL!, name: 'kiosk_access', value, httpOnly: true },
        { url: baseURL!, name: 'kiosk_library', value: 'salem_city_ut' },
    ]);
    await visit(page, '/', 'Sign in');
    expect((await (await page.request.get('/api/resources')).json()).library).toBeNull();
    expect(await continueAsGuest(page)).toMatchObject({ username: 'guest', library: 'Guest', credits: 100 });
});

test('bare shared start URL supports both legacy guest and approved patron login', async ({ page }) => {
    await unlock(page);
    await visit(page, '/?access=' + access, 'Sign in');
    await expect(page).toHaveURL('/');
    expect(await continueAsGuest(page)).toMatchObject({ username: 'guest', library: 'Guest', credits: 100 });
    await button(page, 'End session').click();
    await expect(page).toHaveURL('/');
    await login(page, 'patron', 'test-patron');
    await expect(page.locator('h1')).toHaveText('Hi patron, what would you like to do today?');
    await button(page, 'Sign out').click();
    await expect(page).toHaveURL('/');
});

test('shared Pottsboro start keeps guest credits, resources and signup fixed to the signed library', async ({ page, context, baseURL }) => {
    const other = { url: baseURL!, name: 'kiosk_library', value: 'salem_city_ut' };
    await context.addCookies([other]);
    await unlock(page);
    await context.addCookies([other]);
    await visit(page, '/resources', 'Resources');
    await expect(page.getByText('Pottsboro, TX')).toBeVisible();
    await visit(page, '/', 'Sign in');
    expect(await continueAsGuest(page)).toMatchObject({
        username: 'guest_pottsboro_tx', library: 'Pottsboro, TX', credits: 100,
    });
    const token = await page.evaluate(() => localStorage.getItem('kiosk_token'));
    const headers = { Authorization: 'Bearer ' + token };
    expect((await page.request.post('/api/image', { headers, data: { prompt: 'A blue lake' } })).status()).toBe(200);
    await context.clearCookies({ name: 'kiosk_library' });
    const after = await page.request.post('/api/auth/guest');
    expect((await after.json()).user).toMatchObject({ username: 'guest_pottsboro_tx', credits: 99 });
    await button(page, 'End session').click();
    await expect(page).toHaveURL('/');
    await context.addCookies([other]);

    const signup = page.waitForResponse('**/api/auth/signup');
    await register(page, 'Pottsboro, TX', 'localreader');
    await expect(page.locator('h1')).toHaveText('Your account is waiting for approval');
    const response = await signup;
    expect(response.status()).toBe(201);
    expect((await response.json()).user).toMatchObject({ library: 'Pottsboro, TX', status: 'PENDING' });
    const crossLibrary = await page.request.post('/api/auth/signup', {
        data: { ...response.request().postDataJSON(), username: 'otherreader', library: 'Salem City, UT' },
    });
    expect(crossLibrary.status()).toBe(403);
});

test('pending signups and heartbeats leave one seat for exactly one concurrent approved login', async ({ page }) => {
    const db = await new PrismaPg({ connectionString: process.env.DATABASE_URL! }).connect();
    const query = async (sql: string) => (await db.queryRaw({ sql, args: [], argTypes: [] })).rows;
    const seats = () => query(`SELECT "userId" FROM "ActiveSession" WHERE library = 'Pottsboro, TX'`);
    const signIn = (username: string, password: string) => page.request.post('/api/auth/login', { data: { username, password } });
    const headers = (token: string) => ({ Authorization: 'Bearer ' + token });
    const signOut = async (token: string) => {
        expect((await page.request.post('/api/auth/logout', { headers: headers(token) })).status()).toBe(200);
    };
    try {
        await unlock(page);
        expect(await query(`SELECT "maxConcurrentSessions" FROM "Library" WHERE name = 'Pottsboro, TX'`)).toEqual([[1]]);
        const signup = page.waitForResponse('**/api/auth/signup');
        await register(page, 'Pottsboro, TX', 'waitingreader');
        await expect(page.locator('h1')).toHaveText('Your account is waiting for approval');
        const { token } = await (await signup).json();
        for (let i = 0; i < 2; i++) {
            expect((await page.request.post('/api/auth/heartbeat', { headers: headers(token) })).status()).toBe(204);
        }
        expect((await page.request.post('/api/chat', { headers: headers(token) })).status()).toBe(403);
        expect(await seats(), 'seats after pending signup and heartbeats').toEqual([]);
        const approved = await signIn('patron', 'test-patron');
        expect(approved.status()).toBe(200);
        const patron = await approved.json();
        const waiting = await signIn('waitingreader', 'reader123');
        expect(waiting.status()).toBe(200);
        expect((await waiting.json()).user.status).toBe('PENDING');
        expect(await seats()).toEqual([[patron.user.id]]);
        await signOut(patron.token);

        await query(`UPDATE "User" SET status = 'APPROVED' WHERE username = 'waitingreader'`);
        // Hold both user rows so the first seat insert waits on its foreign key.
        // Without the library lock both requests would count zero before either insert finishes.
        const hold = await db.underlyingDriver().connect();
        await hold.query('BEGIN');
        await hold.query(`SELECT id FROM "User" WHERE username IN ('patron', 'waitingreader') FOR UPDATE`);
        const logins = Promise.all([signIn('patron', 'test-patron'), signIn('waitingreader', 'reader123')]);
        try {
            await expect.poll(() => query(`
                SELECT count(*)::int FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'
            `), { message: 'both logins waiting in PostgreSQL', timeout: 4000 }).toEqual([[2]]);
        } finally {
            await hold.query('ROLLBACK');
            hold.release();
        }
        const attempts = await logins;
        expect(attempts.map(r => r.status()).sort(), 'approved logins at capacity one').toEqual([200, 409]);
        expect((await attempts.find(r => r.status() === 409)!.json()).code).toBe('LIBRARY_AT_CAPACITY');
        const winner = await attempts.find(r => r.status() === 200)!.json();
        expect(await seats()).toEqual([[winner.user.id]]);
        await signOut(winner.token);
    } finally {
        await db.dispose();
    }
});
