import { describe, expect, it } from 'vitest';
import { COMMENT_MAX_LENGTH, parseSurvey, sessionElapsedMs, sessionLengthBucket, shouldOfferExitSurvey } from './survey';

const MINUTE = 60_000;

describe('exit survey rule', () => {
    it('offers the survey only after more than five minutes', () => {
        expect(shouldOfferExitSurvey(5 * MINUTE)).toBe(false);
        expect(shouldOfferExitSurvey(5 * MINUTE + 1)).toBe(true);
        expect(shouldOfferExitSurvey(1001, 1000)).toBe(true);
    });

    it('does not offer the survey when the visit length is unknown', () => {
        for (const startedAt of [null, '', 'garbage', '2000']) {
            const elapsed = sessionElapsedMs(startedAt, 1000);
            expect(elapsed).toBeNull();
            expect(shouldOfferExitSurvey(elapsed)).toBe(false);
            expect(sessionLengthBucket(elapsed)).toBeUndefined();
        }
        expect(sessionElapsedMs('1000', 4000)).toBe(3000);
    });

    it('groups the visit length', () => {
        expect([5, 5.1, 15, 15.1, 30, 30.1].map((m) => sessionLengthBucket(m * MINUTE))).toEqual([
            'under_5_min', '5_to_15_min', '5_to_15_min', '15_to_30_min', '15_to_30_min', 'over_30_min',
        ]);
    });
});

describe('parseSurvey', () => {
    it('keeps only known fields', () => {
        expect(parseSurvey({
            trigger: 'exit', sessionLength: '5_to_15_min', aiFamiliarity: 1, usedBefore: false, comment: ' ok ',
            username: 'patron', ip: '10.0.0.1', library: 'x', libraryName: 'Pottsboro, TX', submittedAt: '2020-01-01', id: 'x',
        })).toEqual({ survey: { trigger: 'exit', sessionLength: '5_to_15_min', libraryName: 'Pottsboro, TX', aiFamiliarity: 1, usedBefore: false, comment: 'ok' } });
    });

    it('accepts one answer, and null for the ones left out', () => {
        expect(parseSurvey({ trigger: 'button', completedTasks: null, usedGuide: true, guideHelpfulness: 5 }))
            .toEqual({ survey: { trigger: 'button', usedGuide: true, guideHelpfulness: 5 } });
    });

    it.each([
        [null, 'Invalid survey'],
        [[], 'Invalid survey'],
        [{ aiFamiliarity: 3 }, 'Invalid trigger'],
        [{ trigger: 'exit', sessionLength: '7 minutes', aiFamiliarity: 3 }, 'Invalid sessionLength'],
        [{ trigger: 'exit', libraryName: 7, aiFamiliarity: 3 }, 'Invalid libraryName'],
        [{ trigger: 'exit', aiFamiliarity: 0 }, 'Invalid aiFamiliarity'],
        [{ trigger: 'exit', experienceRating: 2.5 }, 'Invalid experienceRating'],
        [{ trigger: 'exit', kioskUsefulness: '4' }, 'Invalid kioskUsefulness'],
        [{ trigger: 'exit', aiFrequency: 'hourly' }, 'Invalid aiFrequency'],
        [{ trigger: 'exit', increasedInterest: true }, 'Invalid increasedInterest'],
        [{ trigger: 'exit', hasSubscription: 'yes' }, 'Invalid hasSubscription'],
        [{ trigger: 'exit', completedTasks: true, tasksCompleted: 6 }, 'Invalid tasksCompleted'],
        [{ trigger: 'exit', tasksCompleted: 2 }, 'Invalid tasksCompleted'],
        [{ trigger: 'exit', usedGuide: false, guideHelpfulness: 2 }, 'Invalid guideHelpfulness'],
        [{ trigger: 'exit', comment: 'x'.repeat(COMMENT_MAX_LENGTH + 1) }, 'Invalid comment'],
        [{ trigger: 'exit', comment: '   ' }, 'Answer at least one question'],
    ])('rejects %j', (body, error) => {
        expect(parseSurvey(body)).toEqual({ error });
    });
});
