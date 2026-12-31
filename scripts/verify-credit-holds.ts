/**
 * End-to-end verification for the credit hold-and-settle implementation.
 *
 * Run with: `npm run verify:credits`
 *
 * Creates a sentinel user (`verify_credithold_<ts>`) and a handful of
 * MediaSession rows against the configured Postgres, walks through:
 *   1. burn   — hold cleared, balance unchanged
 *   2. refund — hold cleared, balance += held amount
 *   3. idempotency — second settle is a no-op
 *   4. sweeper — backdated row gets refunded by sweepStaleCreditHolds
 *   5. refundCredits standalone
 *   6. guest logout removes only settled holds from the ending visit
 *
 * Cleans up every row it created in a finally-block, even on assertion
 * failure. Safe to re-run.
 */

import { NextRequest } from 'next/server';
import { prisma } from '../src/lib/db';
import {
    settleCreditHold,
    refundCredits,
    sweepStaleCreditHolds,
} from '../src/lib/credits';

const STARTING_CREDITS = 100;
const HOLD = 25;

let userId: string | null = null;
const createdMediaSessionIds: string[] = [];

function ok(label: string) {
    console.log(`  ✓ ${label}`);
}

function fail(label: string, expected: unknown, actual: unknown): never {
    console.error(`  ✗ ${label}`);
    console.error(`    expected: ${JSON.stringify(expected)}`);
    console.error(`    actual:   ${JSON.stringify(actual)}`);
    throw new Error(`assertion failed: ${label}`);
}

function assertEq<T>(label: string, expected: T, actual: T) {
    if (expected !== actual) fail(label, expected, actual);
    else ok(label);
}

async function getBalance(): Promise<number> {
    const u = await prisma.user.findUniqueOrThrow({ where: { id: userId! }, select: { credits: true } });
    return u.credits;
}

async function getHeld(id: string): Promise<number | null> {
    const r = await prisma.mediaSession.findUniqueOrThrow({ where: { id }, select: { heldCredits: true } });
    return r.heldCredits;
}

async function createHeldSession(amount: number, createdAt?: Date): Promise<string> {
    const row = await prisma.mediaSession.create({
        data: {
            userId: userId!,
            mode: 'video',
            prompt: 'verify-credithold',
            // No remote job exists. Exercise the unknown-status cutoff locally.
            providerRunId: null,
            storageProvider: 'R2',
            storageStatus: 'PENDING',
            heldCredits: amount,
            ...(createdAt ? { createdAt } : {}),
        },
        select: { id: true },
    });
    createdMediaSessionIds.push(row.id);
    return row.id;
}

async function resetBalance() {
    await prisma.user.update({
        where: { id: userId! },
        data: {
            credits: STARTING_CREDITS,
            // Pin creditsResetAt comfortably in the future so refunds don't
            // accidentally cross the weekly reset boundary mid-test.
            creditsResetAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        },
    });
}

async function setup() {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const username = `verify_credithold_${suffix}`;
    const user = await prisma.user.create({
        data: {
            username,
            passwordHash: 'verify-only-not-a-real-hash',
            library: 'Verify',
            role: 'PATRON',
            status: 'APPROVED',
            credits: STARTING_CREDITS,
            creditsResetAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        },
        select: { id: true },
    });
    userId = user.id;
    console.log(`Created sentinel user ${username} (${userId}) credits=${STARTING_CREDITS}`);
}

async function teardown() {
    if (createdMediaSessionIds.length > 0) {
        await prisma.mediaSession.deleteMany({ where: { id: { in: createdMediaSessionIds } } });
        console.log(`Deleted ${createdMediaSessionIds.length} MediaSession row(s)`);
    }
    if (userId) {
        await prisma.user.delete({ where: { id: userId } });
        console.log(`Deleted sentinel user ${userId}`);
    }
}

async function scenarioBurn() {
    console.log('\nScenario 1: burn');
    await resetBalance();
    const balBefore = await getBalance();
    const id = await createHeldSession(HOLD);

    const claimed = await settleCreditHold(id, 'burn');
    assertEq('settleCreditHold returns true on claim', true, claimed);
    assertEq('heldCredits cleared', null, await getHeld(id));
    assertEq('balance unchanged', balBefore, await getBalance());
}

async function scenarioRefund() {
    console.log('\nScenario 2: refund');
    await resetBalance();
    const balBefore = await getBalance();
    const id = await createHeldSession(HOLD);

    const claimed = await settleCreditHold(id, 'refund');
    assertEq('settleCreditHold returns true on claim', true, claimed);
    assertEq('heldCredits cleared', null, await getHeld(id));
    assertEq('balance += HOLD', balBefore + HOLD, await getBalance());
}

async function scenarioIdempotent() {
    console.log('\nScenario 3: double-settle idempotency');
    await resetBalance();
    const balBefore = await getBalance();
    const id = await createHeldSession(HOLD);

    const first = await settleCreditHold(id, 'refund');
    const second = await settleCreditHold(id, 'refund');
    assertEq('first settle claims', true, first);
    assertEq('second settle is a no-op', false, second);
    assertEq('balance incremented exactly once', balBefore + HOLD, await getBalance());
}

async function scenarioSweeper() {
    console.log('\nScenario 4: sweeper picks up stale holds, ignores fresh ones');
    await resetBalance();
    const balBefore = await getBalance();

    const oldId = await createHeldSession(10, new Date(Date.now() - 5 * 60 * 60 * 1000));
    const pendingId = await createHeldSession(10, new Date(Date.now() - 2 * 60 * 60 * 1000));
    const freshId = await createHeldSession(7);

    const refunded = await sweepStaleCreditHolds(30);
    // sweepStaleCreditHolds counts ALL stale rows in the DB matching the cutoff,
    // not just ours. Assert ours specifically.
    assertEq('stale row heldCredits cleared', null, await getHeld(oldId));
    assertEq('unconfirmed job remains held before the cutoff', 10, await getHeld(pendingId));
    assertEq('refunded video cannot be delivered', 'FAILED',
        (await prisma.mediaSession.findUniqueOrThrow({ where: { id: oldId } })).storageStatus);
    assertEq('fresh row heldCredits untouched', 7, await getHeld(freshId));
    // Balance must reflect our row only — other stale rows in the DB would
    // refund to their own users.
    assertEq('balance += stale hold amount (10)', balBefore + 10, await getBalance());
    console.log(`  ↪ sweepStaleCreditHolds(30) reported ${refunded} row(s) total`);
}

async function scenarioRefundCredits() {
    console.log('\nScenario 5: refundCredits standalone');
    await resetBalance();
    const balBefore = await getBalance();

    await refundCredits(userId!, 13);
    assertEq('refundCredits adds amount', balBefore + 13, await getBalance());

    await refundCredits(userId!, 0);
    assertEq('refundCredits ignores zero', balBefore + 13, await getBalance());
}

async function scenarioGuestLogout() {
    console.log('\nScenario 6: guest logout after idle expiry');
    // The request and handler run in this process with the same temporary key.
    process.env.JWT_SECRET = crypto.randomUUID();
    const { signToken } = await import('@/lib/auth');
    const { POST: logout } = await import('@/app/api/auth/logout/route');
    const { POST: cleanup } = await import('@/app/api/auth/cleanup/route');
    const jti = crypto.randomUUID();
    const guest = await prisma.user.update({
        where: { id: userId! },
        data: {
            role: 'GUEST',
            sessions: { create: { jti, library: 'Verify', lastActivity: new Date(Date.now() - 15 * 60_000) } },
        },
    });
    const token = await signToken({ userId: guest.id, username: guest.username, role: 'GUEST', library: 'Verify', jti });
    const settled = `guest-${jti}-done`;
    const pending = `guest-${jti}-pending`;
    const other = `guest-${crypto.randomUUID()}-done`;
    const video = { userId: guest.id, mode: 'video', prompt: '' };
    await prisma.mediaSession.createMany({ data: [
        { ...video, id: settled, storageStatus: 'PAID' },
        { ...video, id: pending, heldCredits: HOLD },
        { ...video, id: other, storageStatus: 'PAID' },
    ] });
    createdMediaSessionIds.push(settled, pending, other);

    const response = await logout(new NextRequest('https://kiosk.test/api/auth/logout', {
        method: 'POST', headers: { Authorization: `Bearer ${token}` },
    }));
    assertEq('guest logout succeeds', 200, response.status);
    assertEq('visit revoked', 0, await prisma.activeSession.count({ where: { jti } }));
    assertEq('settled row removed by logout alone', 0, await prisma.mediaSession.count({ where: { id: settled } }));
    const late = await cleanup(new NextRequest('https://kiosk.test/api/auth/cleanup', {
        method: 'POST', body: JSON.stringify({ token }),
    }));
    assertEq('late cleanup succeeds', 200, late.status);
    assertEq('pending hold survives', HOLD, await getHeld(pending));
    assertEq('other visit survives', 1, await prisma.mediaSession.count({ where: { id: other } }));
}

async function main() {
    await setup();
    try {
        await scenarioBurn();
        await scenarioRefund();
        await scenarioIdempotent();
        await scenarioSweeper();
        await scenarioRefundCredits();
        await scenarioGuestLogout();
        console.log('\nAll scenarios passed ✓');
    } finally {
        console.log('\nCleaning up...');
        await teardown();
        await prisma.$disconnect();
    }
}

main().catch((err) => {
    console.error('Verification failed:', err);
    process.exit(1);
});
