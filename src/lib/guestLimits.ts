import { formatCredits } from './creditCosts';

/** Why a guest cannot use a tool right now. Trying again does not help, so screens show it as is. */
export interface GuestLimit {
    title: string;
    message: string;
}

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
