import { describe, expect, it } from 'vitest';
import { guestCreditLimit } from './guestLimits';

describe('guestCreditLimit', () => {
    it('says the credits are used up only when none are left', () => {
        expect(guestCreditLimit(0, 1).message).toBe(
            "This library's guest credits are used up until Monday. Chat is still free. A librarian can add more."
        );
    });

    it('says how many are left when the tool costs more than that', () => {
        expect(guestCreditLimit(10, 15).message).toBe(
            "This library's guests have 10 credits left until Monday, and this needs 15. Chat is still free. A librarian can add more."
        );
    });
});
