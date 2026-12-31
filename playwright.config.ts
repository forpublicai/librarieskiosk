import { defineConfig } from '@playwright/test';

if (!process.env.PORT || process.env.KIOSK_ACCESS_TOKEN !== 'local-test-device') {
    throw new Error('Use npm run test:e2e to provision the isolated kiosk');
}

const baseURL = `http://localhost:${process.env.PORT}`;

export default defineConfig({
    testDir: './e2e',
    testMatch: '**/*.pw.ts',
    workers: 1,
    use: { baseURL, trace: 'retain-on-failure' },
    webServer: [{
        command: 'npm run start -- --hostname 127.0.0.1',
        env: { NODE_OPTIONS: '--import=./e2e/provider.mjs' },
        url: baseURL,
        reuseExistingServer: false,
    }, {
        command: 'npm run start -- --hostname 127.0.0.1',
        env: { PORT: process.env.UNCONFIGURED_PORT!, KIOSK_ACCESS_TOKEN: '', KIOSK_LIBRARY_TOKENS: '' },
        port: Number(process.env.UNCONFIGURED_PORT),
        reuseExistingServer: false,
    }],
});
