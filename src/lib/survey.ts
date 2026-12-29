/**
 * The patron survey: question wording, answer rules and the exit-popup rule.
 * Shared by the form and by POST /api/survey, so both always agree.
 */

/** Set at sign-in and removed at logout. Read on exit to tell how long the visit was. */
export const SESSION_STARTED_KEY = 'kiosk_session_started';

/** The exit popup shows only after a visit longer than this. */
export const EXIT_SURVEY_AFTER_MS = 5 * 60 * 1000;

export const COMMENT_MAX_LENGTH = 1000;

/** The last quick-tap choice means "5 or more". */
export const MAX_TASKS_CHOICE = 5;

export const AI_FREQUENCY = [
    { value: 'never', label: 'Never', detail: '(I am a first-time or non-user)' },
    { value: 'rarely', label: 'Rarely', detail: '(Less than once a week)' },
    { value: 'occasionally', label: 'Occasionally', detail: '(1–2 times per week)' },
    { value: 'frequently', label: 'Frequently', detail: '(3–5 times per week)' },
    { value: 'daily', label: 'Daily', detail: '(Every day)' },
] as const;

export const QUESTIONS = {
    aiFamiliarity: 'On a scale of 1-5, how familiar are you with using AI tools?',
    kioskUsefulness: 'On a scale of 1-5, how useful do you find the kiosk?',
    aiFrequency: 'How often do you use AI tools each week?',
    increasedInterest: 'Has Public AI in the library increased your interest in using or exploring AI?',
    hasSubscription: 'Do you have a personal subscription to one or more AI tools at home?',
    experienceRating: 'On a scale of 1-5, how would you rate your latest experience with the Public AI kiosk?',
    completedTasks: 'Were you able to complete your intended tasks today?',
    tasksCompleted: 'How many tasks did you complete?',
    usedGuide: 'Did you use the Learning Guide feature in any tool?',
    guideHelpfulness: 'On a scale of 1-5, how helpful was it?',
    usedBefore: 'Did you use the kiosk any other time in the past?',
    comment: 'Any additional feedback',
} as const;

export type SurveyTrigger = 'button' | 'exit';
export type SessionLength = 'under_5_min' | '5_to_15_min' | '15_to_30_min' | 'over_30_min';

/** Every question is optional, so every answer can be missing. */
export interface SurveyAnswers {
    aiFamiliarity?: number;
    kioskUsefulness?: number;
    aiFrequency?: (typeof AI_FREQUENCY)[number]['value'];
    increasedInterest?: 'yes' | 'no' | 'unsure';
    hasSubscription?: boolean;
    experienceRating?: number;
    completedTasks?: boolean;
    /** Only with completedTasks: true. 5 means "5 or more". */
    tasksCompleted?: number;
    usedGuide?: boolean;
    /** Only with usedGuide: true. */
    guideHelpfulness?: number;
    usedBefore?: boolean;
    comment?: string;
}

export interface SurveySubmission extends SurveyAnswers {
    trigger: SurveyTrigger;
    sessionLength?: SessionLength;
    /** The signed-in patron's library. The server stores it only if it is a known Library.name. */
    libraryName?: string;
}

/** Milliseconds since sign-in, or null when the start is unknown or in the future. */
export function sessionElapsedMs(startedAt: string | null, now: number): number | null {
    const started = Number(startedAt);
    if (!startedAt || !Number.isFinite(started) || started > now) return null;
    return now - started;
}

/** An unknown visit length never shows the popup. */
export function shouldOfferExitSurvey(elapsedMs: number | null, afterMs = EXIT_SURVEY_AFTER_MS): boolean {
    return elapsedMs !== null && elapsedMs > afterMs;
}

/** A coarse bucket, so a row can't be matched to one visit by its exact length. */
export function sessionLengthBucket(elapsedMs: number | null): SessionLength | undefined {
    if (elapsedMs === null) return undefined;
    const minutes = elapsedMs / 60_000;
    if (minutes <= 5) return 'under_5_min';
    if (minutes <= 15) return '5_to_15_min';
    if (minutes <= 30) return '15_to_30_min';
    return 'over_30_min';
}

const scale = (value: unknown) => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 5;
const yesNo = (value: unknown) => typeof value === 'boolean';
const oneOf = (options: readonly string[]) => (value: unknown) => typeof value === 'string' && options.includes(value);

const RULES: Record<Exclude<keyof SurveyAnswers, 'comment'>, (value: unknown) => boolean> = {
    aiFamiliarity: scale,
    kioskUsefulness: scale,
    aiFrequency: oneOf(AI_FREQUENCY.map((option) => option.value)),
    increasedInterest: oneOf(['yes', 'no', 'unsure']),
    hasSubscription: yesNo,
    experienceRating: scale,
    completedTasks: yesNo,
    tasksCompleted: (value) => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_TASKS_CHOICE,
    usedGuide: yesNo,
    guideHelpfulness: scale,
    usedBefore: yesNo,
};
const isTrigger = oneOf(['button', 'exit']);
const isSessionLength = oneOf(['under_5_min', '5_to_15_min', '15_to_30_min', 'over_30_min']);

/**
 * Checks an untrusted request body and copies only the known survey fields, so
 * anything else a client sends is never stored.
 */
export function parseSurvey(body: unknown): { survey: SurveySubmission } | { error: string } {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Invalid survey' };
    const input = body as Record<string, unknown>;
    const missing = (value: unknown) => value === undefined || value === null;

    if (!isTrigger(input.trigger)) return { error: 'Invalid trigger' };
    if (!missing(input.sessionLength) && !isSessionLength(input.sessionLength)) return { error: 'Invalid sessionLength' };
    if (!missing(input.libraryName) && typeof input.libraryName !== 'string') return { error: 'Invalid libraryName' };

    const answers: Record<string, unknown> = {};
    for (const [field, isValid] of Object.entries(RULES)) {
        if (missing(input[field])) continue;
        if (!isValid(input[field])) return { error: `Invalid ${field}` };
        answers[field] = input[field];
    }
    if ('tasksCompleted' in answers && answers.completedTasks !== true) return { error: 'Invalid tasksCompleted' };
    if ('guideHelpfulness' in answers && answers.usedGuide !== true) return { error: 'Invalid guideHelpfulness' };

    if (!missing(input.comment)) {
        if (typeof input.comment !== 'string' || input.comment.length > COMMENT_MAX_LENGTH) return { error: 'Invalid comment' };
        const comment = input.comment.trim();
        if (comment) answers.comment = comment;
    }
    if (Object.keys(answers).length === 0) return { error: 'Answer at least one question' };

    return {
        survey: {
            ...(answers as SurveyAnswers),
            trigger: input.trigger as SurveyTrigger,
            ...(missing(input.sessionLength) ? {} : { sessionLength: input.sessionLength as SessionLength }),
            ...(missing(input.libraryName) ? {} : { libraryName: input.libraryName as string }),
        },
    };
}
