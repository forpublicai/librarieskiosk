import { formatCredits } from './creditCosts';

/**
 * Guests share one weekly credit pool per library, so each visit (one guest
 * token, from Continue as guest to End session) gets this many videos.
 */
export const GUEST_VIDEOS_PER_VISIT = 1;

/** Why a guest cannot use a tool right now. Trying again does not help, so screens show it as is. */
export interface GuestLimit {
    title: string;
    message: string;
}

export const GUEST_VIDEO_LIMIT: GuestLimit = {
    title: `Each guest visit includes ${GUEST_VIDEOS_PER_VISIT} video`,
    message: 'You have made yours, and this keeps credits for other guests. You can still use Chat, Image, Music and Code.',
};

export function guestCreditLimit(credits: number, required: number): GuestLimit {
    const next = 'Chat is still free. A librarian can add more.';
    return credits > 0
        ? {
            title: 'Not enough guest credits',
            message: `This library's guests have ${formatCredits(credits)} left until Monday, and this needs ${required}. ${next}`,
        }
        : {
            title: 'No guest credits left',
            message: `This library's guest credits are used up until Monday. ${next}`,
        };
}
