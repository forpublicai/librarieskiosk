import 'server-only';

import { prisma } from './db';
import { GUEST_VIDEOS_PER_VISIT } from './guestLimits';

// Guest tokens last 8 hours, so older rows can no longer affect a visit.
const KEEP_MS = 24 * 60 * 60 * 1000;

export interface GuestVideoClaim {
    jti: string;
    slot: number;
}

/**
 * Claims one of this visit's videos, or returns null when none are left.
 * The (jti, slot) primary key lets only one of several concurrent requests win.
 */
export async function claimGuestVideo(jti: string): Promise<GuestVideoClaim | null> {
    await prisma.guestVideo.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - KEEP_MS) } } });

    for (let slot = 1; slot <= GUEST_VIDEOS_PER_VISIT; slot += 1) {
        const claim = { jti, slot };
        const { count } = await prisma.guestVideo.createMany({ data: claim, skipDuplicates: true });
        if (count > 0) return claim;
    }
    return null;
}

/** Remembers the provider's run, so a clip that fails later can be given back. */
export async function setGuestVideoRun(claim: GuestVideoClaim, runId: string): Promise<void> {
    await prisma.guestVideo.update({ where: { jti_slot: claim }, data: { runId } });
}

/** Gives a video back when it was never made. Repeating the call for the same run changes nothing. */
export async function releaseGuestVideo(video: GuestVideoClaim | { jti: string; runId: string }): Promise<void> {
    await prisma.guestVideo.deleteMany({ where: video });
}
