import 'server-only';
import { SESSION_IDLE_MS } from '@/lib/auth';
import { prisma } from '@/lib/db';

/**
 * Take one of the library's kiosk seats for this session. Returns false when
 * they are all in use. People signed in from home never count here, so they
 * cannot lock anyone out of the kiosk, and their sessions are not swept here.
 */
export async function claimKioskSeat(user: { id: string; library: string }, jti: string): Promise<boolean> {
    const library = await prisma.library.findUnique({
        where: { name: user.library },
        select: { maxConcurrentSessions: true },
    });
    const kiosk = { library: user.library, remote: false };
    await prisma.activeSession.deleteMany({
        where: { ...kiosk, lastActivity: { lt: new Date(Date.now() - SESSION_IDLE_MS) } },
    });
    const active = await prisma.activeSession.count({ where: kiosk });
    if (active >= (library?.maxConcurrentSessions ?? 1)) return false;

    await prisma.activeSession.create({ data: { userId: user.id, library: user.library, jti } });
    return true;
}
