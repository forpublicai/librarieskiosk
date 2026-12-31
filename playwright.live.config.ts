import { defineConfig } from '@playwright/test';

const baseURL = process.env.LIVE_KIOSK_URL;
if (process.env.CI || !process.env.KIOSK_ACCESS_TOKEN || !baseURL ||
    !/^(https:\/\/librarieskiosk\.vercel\.app|http:\/\/localhost:\d+)$/.test(baseURL)) {
    throw new Error('Run locally with LIVE_KIOSK_URL (production or localhost origin) and KIOSK_ACCESS_TOKEN.');
}

export default defineConfig({
    testDir: './live',
    testMatch: 'kiosk.live.ts',
    workers: 1,
    retries: 0,
    timeout: 300_000,
    reporter: 'list',
    outputDir: './test-results/live',
    use: {
        baseURL, viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce',
        trace: 'off', video: 'off', screenshot: 'off', actionTimeout: 8_000,
    },
});
