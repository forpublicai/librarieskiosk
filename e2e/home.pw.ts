import net from 'node:net';
import { expect, type Page } from '@playwright/test';
import { button, login, test, unlock, visit } from './fixtures';

// The library's own card system. Real SIP2 over TCP, with made-up cards.
const cards: Record<string, string> = { '21234000000017': '4321', '21234000000025': '8765' };
let cardServer: net.Server;

test.beforeAll(async () => {
    cardServer = net.createServer(socket => {
        socket.on('error', () => {});
        socket.on('data', data => {
            const message = data.toString();
            if (message.startsWith('93')) return socket.write(message.includes('CNpublicai|COlocal|') ? '941\r' : '940\r');
            const number = /\|AA([^|]*)\|/.exec(message)?.[1] ?? '';
            const pin = /\|AD([^|]*)\|/.exec(message)?.[1];
            const known = number in cards;
            const good = known && cards[number] === pin;
            socket.write('64' + ' '.repeat(14) + '00020261230    120000' + '0000'.repeat(6)
                + `AO|AA${number}|AEReader, Sam|BL${known ? 'Y' : 'N'}|CQ${good ? 'Y' : 'N'}|\r`);
        });
    });
    await new Promise<void>(resolve => cardServer.listen(Number(process.env.SIP2_PORT), '127.0.0.1', resolve));
});
test.afterAll(() => { cardServer.close(); });

const card = (page: Page) => page.getByLabel('Library card number');
const pin = (page: Page) => page.getByLabel('PIN', { exact: true });

async function signInWithCard(page: Page, number: string, secret: string) {
    await card(page).fill(number);
    await pin(page).fill(secret);
    await button(page, 'Sign in').click();
}

async function ask(page: Page, question: string) {
    await page.getByRole('link', { name: /^Chat/ }).click();
    await expect(page).toHaveURL('/chat');
    await page.getByRole('textbox').fill(question);
    await button(page, 'Send message').click();
    await expect(page.getByText('Answer: café ☕ for ' + question)).toBeVisible();
}

test('library card opens the tools from home and keeps the work', async ({ page, context, expected }) => {
    await visit(page, '/signin', 'Find your library');
    await page.getByLabel('Library, city or state').fill('tx potts');
    await expect(page.getByRole('list', { name: 'Libraries' }).getByRole('button')).toHaveCount(1);
    await button(page, 'Pottsboro, TX').click();

    expected.add('401 /api/auth/home');
    await signInWithCard(page, '2 1234 00000 0017', '1111');
    await expect(page.getByRole('alert').filter({ hasText: 'do not match' })).toBeVisible();
    await expect(pin(page)).toHaveValue('');

    await page.getByLabel('This is my own device').check();
    await signInWithCard(page, '2 1234 00000 0017', '4321');
    await expect(page.locator('h1')).toHaveText('What would you like to do today?');
    await expect(page.getByText('From your library: Pottsboro, TX')).toBeVisible();
    await expect(page.getByText('Reader, Sam')).toHaveCount(0);
    const access = (await context.cookies()).find(c => c.name === 'home_access')!;
    expect(access.httpOnly).toBe(true);
    expect(access.expires - Date.now() / 1000).toBeGreaterThan(13 * 24 * 3600);
    await ask(page, 'Home question');
    const pastChat = page.getByRole('button', { name: /Home question/ }).first();
    await expect(pastChat).toBeVisible();

    // Two idle days later the device is still signed in.
    await page.evaluate(() => localStorage.setItem('kiosk_last_activity', String(Date.now() - 2 * 24 * 3600_000)));
    await page.reload();
    await expect(pastChat).toBeVisible();

    await visit(page, '/account', 'Your library card');
    await expect(page.getByRole('tab', { name: 'Change password' })).toHaveCount(0);
    await button(page, 'Sign out').click();
    await expect(page).toHaveURL('/signin');
    await expect(page.locator('h1')).toHaveText('Pottsboro, TX');
    expect((await context.cookies()).some(c => c.name === 'home_access')).toBe(false);

    await signInWithCard(page, '21234000000017', '4321');
    await page.getByRole('link', { name: /^Chat/ }).click();
    await expect(pastChat).toBeVisible();

    await page.goto('/account');
    await page.getByRole('tab', { name: 'Delete my work' }).click();
    await page.getByLabel(/to confirm/).fill('delete my account');
    await button(page, 'Delete my work').click();
    await expect(page.locator('h1')).toHaveText('Pottsboro, TX');
    await signInWithCard(page, '21234000000017', '4321');
    await page.getByRole('link', { name: /^Chat/ }).click();
    await expect(page).toHaveURL('/chat');
    await expect(page.getByText('Your past chats will show here.')).toBeVisible();
    await button(page, 'Sign out').click();
    await expect(page).toHaveURL('/signin');
});

test('five wrong PINs lock the card for a while, even for the right PIN', async ({ request }) => {
    const attempt = (secret: string) => request.post('/api/auth/home', {
        data: { library: 'pottsboro_tx', method: 'card', cardNumber: '21234000000025', pin: secret },
    });
    for (let i = 0; i < 5; i++) expect((await attempt('000' + i)).status()).toBe(401);
    expect((await attempt('8765')).status()).toBe(429);
});

test('kiosk account works from home while someone else has the only kiosk seat', async ({ page, browser, baseURL }) => {
    // Pottsboro has one seat. Take it at the kiosk first.
    await unlock(page);
    await login(page, 'patron', 'test-patron');
    await expect(page.locator('h1')).toHaveText('Hi patron, what would you like to do today?');

    const context = await browser.newContext({ baseURL });
    const home = await context.newPage();
    await visit(home, '/signin?library=pottsboro_tx', 'Pottsboro, TX');
    await home.getByRole('tab', { name: 'Kiosk account' }).click();
    await home.getByLabel('Username').fill('patron');
    await home.getByLabel('Password').fill('test-patron');
    await button(home, 'Sign in').click();
    await expect(home.locator('h1')).toHaveText('Hi patron, what would you like to do today?');
    await ask(home, 'Remote question');

    // A home visitor cannot reach the kiosk-only doors.
    for (const path of ['/api/auth/guest', '/api/auth/login', '/api/auth/signup']) {
        expect((await context.request.post(path)).status(), path).toBe(403);
    }
    expect((await context.request.get('/admin')).status()).toBe(403);

    // Not remembered, so ten idle minutes end it. The kiosk session is untouched.
    await home.evaluate(() => localStorage.setItem('kiosk_last_activity', String(Date.now() - 11 * 60_000)));
    await home.reload();
    await expect(home).toHaveURL('/signin');
    await page.reload();
    await expect(page.locator('h1')).toHaveText('Hi patron, what would you like to do today?');
    await button(page, 'Sign out').click();
    await expect(page.locator('h1')).toHaveText('Sign in');
    await context.close();
});

test('each library offers only the sign-in it switched on', async ({ page, request }) => {
    await visit(page, '/signin', 'Find your library');
    await expect(page.getByRole('list', { name: 'Libraries' }).getByRole('button')).toHaveText(['Pottsboro, TX', 'Salem City, UT']);
    await button(page, 'Salem City, UT').click();
    await expect(page.getByLabel('Username')).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(0);

    const send = (data: object) => request.post('/api/auth/home', { data });
    const salem = { library: 'salem_city_ut', method: 'account' };
    expect((await send({ ...salem, method: 'card', cardNumber: '21234000000017', pin: '4321' })).status()).toBe(400);
    expect((await send({ library: 'grapevine_tx', method: 'account', username: 'x', password: 'y' })).status()).toBe(400);
    // Another library's patron, and this library's own admin, are both refused.
    expect((await send({ ...salem, username: 'patron', password: 'test-patron' })).status()).toBe(401);
    expect((await send({ ...salem, username: 'admin_salem', password: 'test-admin' })).status()).toBe(401);
});

test('a kiosk never shows the home sign-in', async ({ page }) => {
    await unlock(page);
    await visit(page, '/signin', 'Sign in');
    await expect(page).toHaveURL('/');
    expect((await page.request.post('/api/auth/home')).status()).toBe(403);
});
