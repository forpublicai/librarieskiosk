import 'server-only';

import type { Prisma } from '@/generated/prisma/client';
import type { TokenPayload } from './auth';
import { prisma } from './db';
import { isR2Enabled } from '@/lib/env';
import { getNanogptKey, pollVideoStatus } from './nanogpt';
import { getFixedWeeklyRenewalWindow, nextFixedWeeklyRenewAt } from './creditRenewalWindow';
import { CREDIT_COSTS, calculateCredits } from './creditCosts';

export class InsufficientCreditsError extends Error {
    constructor() {
        super('Insufficient credits');
        this.name = 'InsufficientCreditsError';
    }
}

/**
 * Credit costs per mode (per 10 seconds for time-based modes).
 * Video: 25 credits per 10s
 * Music: 5 credits per 10s
 * Image: 1 credit (flat)
 * Chat: 0 (free model)
 * Code: 1 credit (flat)
 */
export { CREDIT_COSTS, calculateCredits };

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const WEEKLY_CREDITS: Record<string, number> = {
    SUPER_ADMIN: 9999,
    ADMIN: 1750,
    PATRON: 100,
    GUEST: 100,
};

type DueUser = {
    id: string;
    role: string;
};

type DueLibrary = {
    name: string;
    weeklyPool: number;
};

function hasValidResetDate(resetAt: Date | string | null | undefined): boolean {
    if (!resetAt) return false;
    const resetDate = resetAt instanceof Date ? resetAt : new Date(resetAt);
    return !Number.isNaN(resetDate.getTime());
}

export function renewalIso(resetAt: Date | string | null | undefined): string | null {
    if (!hasValidResetDate(resetAt)) return null;
    return nextFixedWeeklyRenewAt().toISOString();
}

function weeklyCreditsForRole(role: string): number {
    return WEEKLY_CREDITS[role] ?? 100;
}

function weeklyCreditsSqlCase() {
    return `
        CASE
            WHEN "role"::text = 'SUPER_ADMIN' THEN ${WEEKLY_CREDITS.SUPER_ADMIN}
            WHEN "role"::text = 'ADMIN' THEN ${WEEKLY_CREDITS.ADMIN}
            WHEN "role"::text = 'PATRON' THEN ${WEEKLY_CREDITS.PATRON}
            WHEN "role"::text = 'GUEST' THEN ${WEEKLY_CREDITS.GUEST}
            ELSE 100
        END
    `;
}

async function resetDueUserRows(users: DueUser[], resetBoundary: Date): Promise<number> {
    const byResetAmount: Record<string, string[]> = {};

    for (const user of users) {
        const resetAmount = String(weeklyCreditsForRole(user.role));
        byResetAmount[resetAmount] ??= [];
        byResetAmount[resetAmount].push(user.id);
    }

    const results = await Promise.all(Object.entries(byResetAmount).map(([resetAmount, ids]) => (
        prisma.user.updateMany({
            where: {
                id: { in: ids },
                creditsResetAt: { lt: resetBoundary },
            },
            data: {
                credits: Number(resetAmount),
                creditsResetAt: resetBoundary,
            },
        })
    )));

    return results.reduce((total, result) => total + result.count, 0);
}

async function resetDueLibraryRows(libraries: DueLibrary[], resetBoundary: Date, db: Prisma.TransactionClient = prisma): Promise<number> {
    const byWeeklyPool: Record<string, string[]> = {};

    for (const library of libraries) {
        const weeklyPool = String(library.weeklyPool);
        byWeeklyPool[weeklyPool] ??= [];
        byWeeklyPool[weeklyPool].push(library.name);
    }

    const results = await Promise.all(Object.entries(byWeeklyPool).map(([weeklyPool, names]) => (
        db.library.updateMany({
            where: {
                name: { in: names },
                poolResetAt: { lt: resetBoundary },
            },
            data: {
                poolRemaining: Number(weeklyPool),
                poolResetAt: resetBoundary,
            },
        })
    )));

    return results.reduce((total, result) => total + result.count, 0);
}

/**
 * Atomically deducts credits from a user's balance.
 * Throws InsufficientCreditsError if balance is insufficient.
 * Returns the new balance.
 */
export async function deductCredits(userId: string, amount: number): Promise<number> {
    if (amount <= 0) return (await prisma.user.findUnique({ where: { id: userId }, select: { credits: true } }))?.credits ?? 0;

    const { currentResetAt } = getFixedWeeklyRenewalWindow();
    const weeklyCreditsCase = weeklyCreditsSqlCase();
    const updated = await prisma.$queryRawUnsafe<{ credits: number }[]>(
        `
            UPDATE "User"
            SET
                "credits" = CASE
                    WHEN "creditsResetAt" < $2 THEN (${weeklyCreditsCase}) - $3
                    ELSE "credits" - $3
                END,
                "creditsResetAt" = CASE
                    WHEN "creditsResetAt" < $2 THEN $2
                    ELSE "creditsResetAt"
                END
            WHERE "id" = $1
              AND (
                  CASE
                      WHEN "creditsResetAt" < $2 THEN (${weeklyCreditsCase})
                      ELSE "credits"
                  END
              ) >= $3
            RETURNING "credits"
        `,
        userId,
        currentResetAt,
        amount
    );

    if (updated.length === 0) {
        throw new InsufficientCreditsError();
    }

    return updated[0].credits;
}

/**
 * Atomically credit `amount` back to a user's balance.
 *
 * Mirrors `deductCredits`' CASE on `creditsResetAt` so a refund that lands
 * after the weekly window rolled over resets-and-adds rather than being
 * wiped by the renewal.
 */
export async function refundCredits(userId: string, amount: number): Promise<void> {
    if (amount <= 0) return;

    const { currentResetAt } = getFixedWeeklyRenewalWindow();
    const weeklyCreditsCase = weeklyCreditsSqlCase();
    await prisma.$executeRawUnsafe(
        `
            UPDATE "User"
            SET
                "credits" = CASE
                    WHEN "creditsResetAt" < $2 THEN (${weeklyCreditsCase}) + $3
                    ELSE "credits" + $3
                END,
                "creditsResetAt" = CASE
                    WHEN "creditsResetAt" < $2 THEN $2
                    ELSE "creditsResetAt"
                END
            WHERE "id" = $1
        `,
        userId,
        currentResetAt,
        amount
    );
}

/**
 * Settle an outstanding credit hold on a MediaSession row.
 *
 * Atomically claims the hold (only one caller wins under contention) and:
 *  - 'burn'   — clears the hold; balance unchanged (credits already deducted on submit).
 *  - 'refund' — clears the hold and credits the held amount back to the user.
 *
 * Returns true iff this call claimed the hold (false = already settled or no hold).
 */
export async function settleCreditHold(
    mediaSessionId: string,
    outcome: 'burn' | 'refund',
    videoUrl?: string
): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
        // SELECT...FOR UPDATE captures the pre-clear amount under a row lock.
        // (UPDATE...RETURNING returns post-update values, so it can't read the
        // old heldCredits in a single statement.) Concurrent settlers block on
        // the lock; only one sees the WHERE match before the UPDATE clears it.
        const claimed = await tx.$queryRawUnsafe<{ heldCredits: number; userId: string; guest: boolean; providerPending: boolean }[]>(
            `
                SELECT "heldCredits", "userId",
                       EXISTS (SELECT 1 FROM "User" WHERE "id" = "MediaSession"."userId" AND "role" = 'GUEST') AS guest,
                       ("storageProvider" = 'NANOGPT' AND "storageStatus" = 'PENDING') AS "providerPending"
                FROM "MediaSession"
                WHERE "id" = $1 AND "heldCredits" IS NOT NULL
                FOR UPDATE
            `,
            mediaSessionId
        );

        if (claimed.length === 0) return false;

        const { heldCredits, userId, guest, providerPending } = claimed[0];

        // A cleared hold alone is ambiguous on older rows. Record the outcome
        // under the same lock so a poll can distinguish payment from refund.
        if (guest || (outcome === 'refund' && providerPending)) {
            await tx.$executeRawUnsafe('DELETE FROM "MediaSession" WHERE "id" = $1', mediaSessionId);
        } else if (outcome === 'burn') {
            // Keep the clip playable even if the worker stops before the upload.
            await tx.$executeRawUnsafe(
                `UPDATE "MediaSession" SET "heldCredits" = NULL,
                    "resultUrl" = COALESCE($2, "resultUrl"),
                    "sourceProviderUrl" = COALESCE($2, "sourceProviderUrl"),
                    "storageStatus" = CASE WHEN "storageStatus" = 'PENDING' THEN 'PAID' ELSE "storageStatus" END
                    WHERE "id" = $1`,
                mediaSessionId,
                videoUrl ?? null
            );
        } else {
            await tx.$executeRawUnsafe(
                `UPDATE "MediaSession" SET "heldCredits" = NULL, "storageStatus" = 'FAILED',
                    "resultUrl" = NULL, "sourceProviderUrl" = NULL, "objectKey" = NULL, "thumbnailKey" = NULL
                    WHERE "id" = $1`,
                mediaSessionId
            );
        }

        if (outcome === 'burn' || heldCredits <= 0) return true;

        const { currentResetAt } = getFixedWeeklyRenewalWindow();
        const weeklyCreditsCase = weeklyCreditsSqlCase();
        await tx.$executeRawUnsafe(
            `
                UPDATE "User"
                SET
                    "credits" = CASE
                        WHEN "creditsResetAt" < $2 THEN (${weeklyCreditsCase}) + $3
                        ELSE "credits" + $3
                    END,
                    "creditsResetAt" = CASE
                        WHEN "creditsResetAt" < $2 THEN $2
                        ELSE "creditsResetAt"
                    END
                WHERE "id" = $1
            `,
            userId,
            currentResetAt,
            heldCredits
        );
        return true;
    });
}

const VIDEO_HOLD_LIMIT_MS = 4 * 60 * 60 * 1000;

// Reconcile abandoned jobs with the provider before releasing reserved credits.
export async function sweepStaleCreditHolds(minutesOld: number): Promise<number> {
    const now = Date.now();
    const stale = await prisma.mediaSession.findMany({
        where: {
            mode: 'video',
            heldCredits: { not: null },
            createdAt: { lt: new Date(now - minutesOld * 60 * 1000) },
        },
        select: {
            id: true, userId: true, providerRunId: true, createdAt: true,
            user: { select: { library: true, role: true } },
        },
    });

    let refunded = 0;
    for (const row of stale) {
        const apiKey = getNanogptKey(row.user.library);
        let status = 'UNKNOWN';
        let videoUrl: string | undefined;
        if (row.providerRunId) {
            try {
                const result = await pollVideoStatus(row.providerRunId, apiKey);
                videoUrl = result.videoUrl;
                status = result.status.toUpperCase();
            } catch {
                // Leave transient failures for the next sweep, up to the hard limit.
            }
        }

        if (status === 'COMPLETED') {
            if (!videoUrl) continue;
            const guest = row.user.role === 'GUEST';
            const charged = await settleCreditHold(row.id, 'burn', guest ? undefined : videoUrl);
            if (charged && !guest && isR2Enabled()) {
                const { finalizeVideoUpload } = await import('@/lib/mediaPersistence');
                await finalizeVideoUpload({
                    userId: row.userId, mediaSessionId: row.id, providerVideoUrl: videoUrl, apiKey,
                });
            }
        } else if (status === 'FAILED' || status === 'CANCELED' || now - row.createdAt.getTime() >= VIDEO_HOLD_LIMIT_MS) {
            if (await settleCreditHold(row.id, 'refund')) refunded += 1;
        }
    }
    return refunded;
}

/**
 * Get current credit balance for a user.
 */
export async function getBalance(userId: string): Promise<number> {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { credits: true },
    });
    return user?.credits ?? 0;
}

/**
 * Reset user credits if a week has passed since their last reset.
 * Returns the updated user or null if no reset was needed.
 */
export async function resetCreditsIfNeeded(userId: string) {
    const { currentResetAt } = getFixedWeeklyRenewalWindow();
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, role: true, credits: true, creditsResetAt: true },
    });
    if (!user) return null;

    if (user.creditsResetAt >= currentResetAt) return null;

    await resetDueUserRows([user], currentResetAt);
    return prisma.user.findUnique({ where: { id: userId } });
}

export async function resetUsersCreditsIfNeeded(userIds: string[]): Promise<number> {
    const uniqueUserIds = Array.from(new Set(userIds));
    if (uniqueUserIds.length === 0) return 0;

    const { currentResetAt } = getFixedWeeklyRenewalWindow();
    const users = await prisma.user.findMany({
        where: {
            id: { in: uniqueUserIds },
            creditsResetAt: { lt: currentResetAt },
        },
        select: { id: true, role: true },
    });

    return resetDueUserRows(users, currentResetAt);
}

export async function resetAllDueUserCreditsIfNeeded(): Promise<number> {
    const { currentResetAt } = getFixedWeeklyRenewalWindow();
    const users = await prisma.user.findMany({
        where: { creditsResetAt: { lt: currentResetAt } },
        select: { id: true, role: true },
    });

    return resetDueUserRows(users, currentResetAt);
}

export async function resetLibraryPoolIfNeeded(libraryName: string, db: Prisma.TransactionClient = prisma) {
    const { currentResetAt } = getFixedWeeklyRenewalWindow();
    const library = await db.library.findUnique({
        where: { name: libraryName },
    });
    if (!library) return null;

    if (library.poolResetAt < currentResetAt) {
        await resetDueLibraryRows([library], currentResetAt, db);
        return db.library.findUnique({ where: { name: libraryName } });
    }

    return library;
}

export class PoolTransferError extends Error {
    constructor(message: string, readonly status: number) {
        super(message);
    }
}

// Throw on a failed debit so an approval in the same transaction rolls back.
export async function transferPoolCredits(
    tx: Prisma.TransactionClient, library: string, userId: string, amount: number, expectedPool?: number
) {
    const snapshot = await resetLibraryPoolIfNeeded(library, tx);
    const [pool] = await tx.library.updateManyAndReturn({
        where: { name: library, poolRemaining: { gte: amount, equals: expectedPool ?? snapshot?.poolRemaining } },
        data: { poolRemaining: { decrement: amount } },
        select: { poolRemaining: true, poolResetAt: true },
    });
    if (!pool) {
        const current = await tx.library.findUnique({ where: { name: library } });
        const available = current?.poolRemaining ?? 0;
        if (available < amount) throw new PoolTransferError(`Insufficient pool credits. Available: ${available}`, 400);
        throw new PoolTransferError('The pool changed. Check the balance and try again.', 409);
    }
    const user = await tx.user.update({
        where: { id: userId, ...(library === 'System' ? {} : { library }) },
        data: { credits: { increment: amount } },
        select: { id: true, username: true, credits: true },
    });
    return { user, poolRemaining: pool.poolRemaining, poolRenewAt: renewalIso(pool.poolResetAt) };
}

export async function resetLibrariesPoolsIfNeeded(libraryNames?: string[]): Promise<number> {
    const uniqueLibraryNames = libraryNames ? Array.from(new Set(libraryNames)) : null;
    if (uniqueLibraryNames && uniqueLibraryNames.length === 0) return 0;

    const { currentResetAt } = getFixedWeeklyRenewalWindow();
    const libraries = uniqueLibraryNames
        ? await prisma.library.findMany({
            where: {
                name: { in: uniqueLibraryNames },
                poolResetAt: { lt: currentResetAt },
            },
            select: { name: true, weeklyPool: true },
        })
        : await prisma.library.findMany({
            where: { poolResetAt: { lt: currentResetAt } },
            select: { name: true, weeklyPool: true },
        });

    return resetDueLibraryRows(libraries, currentResetAt);
}

/** Count shared guest activity without retaining the prompt. */
export async function logUsage(
    { userId, role }: Pick<TokenPayload, 'userId' | 'role'>,
    mode: string,
    model: string,
    prompt: string,
    creditsUsed: number = 1
): Promise<void> {
    await prisma.usageLog.create({
        data: {
            userId,
            mode,
            model,
            prompt: role === 'GUEST' ? '' : prompt.slice(0, 500),
            creditsUsed,
        },
    });
}
