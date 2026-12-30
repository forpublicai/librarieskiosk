import 'server-only';
import { createHmac } from 'node:crypto';
import { prisma } from '@/lib/db';

/** Library PINs are often four digits, so guessing has to be slow. */
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_ACCOUNT = 5;
// Higher, because a school or a shelter can share one address.
const MAX_PER_ADDRESS = 30;

function hashKey(kind: string, value: string): string {
    return createHmac('sha256', process.env.JWT_SECRET ?? '').update(`${kind}:${value}`).digest('hex');
}

/** Count first, then check, so parallel guesses cannot slip through together. */
async function countAttempt(key: string, now: Date): Promise<number> {
    const resetAt = new Date(now.getTime() + WINDOW_MS);
    const [row] = await prisma.$queryRaw<{ count: number }[]>`
        INSERT INTO "SignInAttempt" ("key", "count", "resetAt") VALUES (${key}, 1, ${resetAt})
        ON CONFLICT ("key") DO UPDATE SET
            "count" = CASE WHEN "SignInAttempt"."resetAt" <= ${now} THEN 1 ELSE "SignInAttempt"."count" + 1 END,
            "resetAt" = CASE WHEN "SignInAttempt"."resetAt" <= ${now} THEN ${resetAt} ELSE "SignInAttempt"."resetAt" END
        RETURNING "count"`;
    return row.count;
}

/** `account` is a card number or username. Call `clear` after a good sign-in. */
export async function limitSignIn(library: string, account: string, address: string) {
    const now = new Date();
    await prisma.signInAttempt.deleteMany({ where: { resetAt: { lte: now } } });
    const accountKey = hashKey('account', `${library}:${account}`);
    const byAddress = await countAttempt(hashKey('address', address), now);
    // Stop here, so a blocked address cannot lock other people's cards.
    const byAccount = byAddress > MAX_PER_ADDRESS ? 0 : await countAttempt(accountKey, now);
    return {
        allowed: byAddress <= MAX_PER_ADDRESS && byAccount <= MAX_PER_ACCOUNT,
        clear: () => prisma.signInAttempt.deleteMany({ where: { key: accountKey } }),
    };
}
