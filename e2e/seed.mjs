// Exercise the real seed CLI on a copy of run.sh's empty, migrated database.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { compareSync } from 'bcryptjs';
import pg from 'pg';

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.equal(process.env.SEED_TARGET, 'test');
const db = new pg.Client({ connectionString: url.href });
await db.connect();
await db.query('CREATE DATABASE seed_checks TEMPLATE postgres');
await db.end();
url.pathname = '/seed_checks';
const copy = new pg.Client({ connectionString: url.href });
await copy.connect();

function seed(overrides, expectedError) {
    const env = { ...process.env, DATABASE_URL: url.href, DOTENV_CONFIG_PATH: '/dev/null', ...overrides };
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', 'tsx', 'prisma/seed.ts'], {
        env, encoding: 'utf8',
    });
    for (const [name, value] of Object.entries(env)) {
        if (/^(SUPER_ADMIN|ADMIN|PATRON)_PASSWORD/.test(name) && value?.trim()) {
            assert(!(stdout + stderr).includes(value), `Seed printed ${name}`);
        }
    }
    assert.equal(status, expectedError ? 1 : 0, expectedError ?? 'Seed should succeed');
    if (expectedError) assert(stderr.includes(expectedError), `Expected seed error about ${expectedError}`);
}

const snapshot = async () => ({
    libraries: (await copy.query('SELECT * FROM "Library" ORDER BY name')).rows,
    users: (await copy.query('SELECT * FROM "User" ORDER BY username')).rows,
});

try {
    seed({ SUPER_ADMIN_PASSWORD: undefined }, 'SUPER_ADMIN_PASSWORD');
    for (const password of [undefined, '   ', 'admin123', 'patron123']) {
        seed({ ADMIN_PASSWORD_FORT_WORTH_TX: password }, 'ADMIN_PASSWORD_FORT_WORTH_TX');
    }
    seed({
        SEED_TARGET: 'production', SEED_TEST_PATRON: 'false',
        SUPER_ADMIN_PASSWORD: process.env.ADMIN_PASSWORD_POTTSBORO_TX,
    }, 'unique password');
    seed({ PATRON_PASSWORD: '' }, 'PATRON_PASSWORD');
    seed({ VERCEL_ENV: 'production' }, 'test patron in production');
    seed({ SEED_TARGET: 'production' }, 'test patron in production');
    assert(isDeepStrictEqual(await snapshot(), { libraries: [], users: [] }), 'Invalid seed wrote rows');

    seed({ SEED_TEST_PATRON: undefined });
    const { users } = await snapshot();
    assert(!users.some(user => user.username === 'patron'));
    const guests = users.filter(user => user.role === 'GUEST');
    assert.equal(guests.length, 12);
    assert(guests.every(user => !compareSync('guest_session', user.passwordHash)));

    seed({});
    await copy.query(`UPDATE "Library" SET "poolRemaining" = 25, "maxConcurrentSessions" = 3;
        UPDATE "User" SET role = 'PATRON', status = 'PENDING', credits = 7, library = 'Custom'
        WHERE username IN ('superadmin', 'admin_pottsboro', 'guest', 'guest_pottsboro_tx', 'patron')`);
    const before = await snapshot();
    const noPasswords = Object.fromEntries(Object.keys(process.env)
        .filter(key => key.includes('PASSWORD')).map(key => [key, undefined]));
    seed(noPasswords);
    assert(isDeepStrictEqual(await snapshot(), before), 'Rerun changed existing libraries or users');
    console.log('PASS seed credentials, production guards, guest hashes and unchanged rerun');
} finally {
    await copy.end();
}
