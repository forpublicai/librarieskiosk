'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Dialog from '@/components/Dialog';
import Button from '@/components/ui/Button';
import Notice from '@/components/ui/Notice';
import TextField from '@/components/ui/TextField';
import { cx } from '@/components/ui/cx';
import {
    AI_FREQUENCY,
    COMMENT_MAX_LENGTH,
    MAX_TASKS_CHOICE,
    QUESTIONS,
    type SessionLength,
    type SurveyAnswers,
    type SurveySubmission,
    type SurveyTrigger,
} from '@/lib/survey';

// If nobody touches the kiosk, the survey warns, then closes and drops the
// answers, so the next patron starts from a clean sign-in page.
const IDLE_WARNING_MS = 2 * 60 * 1000;
const IDLE_CLOSE_MS = IDLE_WARNING_MS + 30 * 1000;
const THANKS_CLOSE_MS = 8 * 1000;
const SEND_TIMEOUT_MS = 8 * 1000;

interface Option<T> {
    value: T;
    label: string;
    detail?: string;
    /** Extra words for screen readers, for example what 1 and 5 mean. */
    hidden?: string;
}

interface ChoicesProps<T> {
    question: string;
    options: readonly Option<T>[];
    value: T | undefined;
    onChange: (value: T) => void;
    /** What the first and last options mean. Shown under a 1-5 scale. */
    anchors?: [string, string];
    /** One option per row, for longer labels. */
    stacked?: boolean;
}

/** One question with a single answer. Native radio inputs give arrow keys and screen reader support. */
function Choices<T extends string | number | boolean>({ question, options, value, onChange, anchors, stacked }: ChoicesProps<T>) {
    const id = useId();
    return (
        <fieldset className="lk-survey__question" role="radiogroup" aria-labelledby={id}>
            <legend id={id} className="lk-survey__legend">{question}</legend>
            <div className={cx('lk-survey__options', stacked && 'lk-survey__options--stacked')}>
                {options.map((option) => (
                    <label key={String(option.value)} className="lk-survey__option">
                        <input
                            type="radio"
                            className="lk-sr"
                            name={id}
                            checked={value === option.value}
                            onChange={() => onChange(option.value)}
                        />
                        <span>
                            {option.label}
                            {option.detail && <span className="lk-survey__detail"> {option.detail}</span>}
                            {option.hidden && <span className="lk-sr"> {option.hidden}</span>}
                        </span>
                    </label>
                ))}
            </div>
            {anchors && (
                <div className="lk-survey__anchors" aria-hidden="true">
                    <span>1 = {anchors[0]}</span>
                    <span>5 = {anchors[1]}</span>
                </div>
            )}
        </fieldset>
    );
}

function Scale({ low, high, ...rest }: { question: string; value: number | undefined; onChange: (value: number) => void; low: string; high: string }) {
    const options = [1, 2, 3, 4, 5].map((n) => ({
        value: n,
        label: String(n),
        hidden: n === 1 ? low : n === 5 ? high : undefined,
    }));
    return <Choices {...rest} options={options} anchors={[low, high]} />;
}

const YES_NO = [{ value: true, label: 'Yes' }, { value: false, label: 'No' }];
const YES_NO_UNSURE = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }, { value: 'unsure', label: 'Unsure' }] as const;
const TASK_COUNTS = Array.from({ length: MAX_TASKS_CHOICE }, (_, i) => ({
    value: i + 1,
    label: i + 1 === MAX_TASKS_CHOICE ? `${MAX_TASKS_CHOICE}+` : String(i + 1),
}));

interface SurveyDialogProps {
    open: boolean;
    trigger: SurveyTrigger;
    sessionLength?: SessionLength;
    libraryName?: string;
    onSent: () => void;
    onClose: () => void;
}

export default function SurveyDialog({ open, ...rest }: SurveyDialogProps) {
    // Mounted only while open, so closing always drops the answers.
    return open ? <OpenSurveyDialog {...rest} /> : null;
}

function OpenSurveyDialog({ trigger, sessionLength, libraryName, onSent, onClose }: Omit<SurveyDialogProps, 'open'>) {
    const [answers, setAnswers] = useState<SurveyAnswers>({});
    const [step, setStep] = useState<1 | 2>(1);
    const [status, setStatus] = useState<'editing' | 'sending' | 'sent'>('editing');
    const [problem, setProblem] = useState<'empty' | 'failed' | null>(null);
    const [closingSoon, setClosingSoon] = useState(false);
    const bodyRef = useRef<HTMLDivElement>(null);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const requestRef = useRef<AbortController | null>(null);
    const onCloseRef = useRef(onClose);
    useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

    // Closing cancels a request that is still running.
    useEffect(() => () => requestRef.current?.abort(), []);

    useEffect(() => {
        if (status === 'sent') {
            const timer = setTimeout(() => onCloseRef.current(), THANKS_CLOSE_MS);
            return () => clearTimeout(timer);
        }
        let warn: ReturnType<typeof setTimeout>;
        let close: ReturnType<typeof setTimeout>;
        const stop = () => { clearTimeout(warn); clearTimeout(close); };
        const restart = () => {
            stop();
            setClosingSoon(false);
            warn = setTimeout(() => setClosingSoon(true), IDLE_WARNING_MS);
            close = setTimeout(() => onCloseRef.current(), IDLE_CLOSE_MS);
        };
        const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove'];
        events.forEach((name) => window.addEventListener(name, restart, { passive: true }));
        restart();
        return () => {
            stop();
            events.forEach((name) => window.removeEventListener(name, restart));
        };
    }, [status]);

    const set = <K extends keyof SurveyAnswers>(field: K, value: SurveyAnswers[K]) => {
        setProblem(null);
        setAnswers((prev) => {
            const next = { ...prev, [field]: value };
            // A follow-up only counts while its question is answered "Yes".
            if (!next.completedTasks) delete next.tasksCompleted;
            if (!next.usedGuide) delete next.guideHelpfulness;
            return next;
        });
    };

    const goTo = (next: 1 | 2) => {
        setProblem(null);
        setStep(next);
        bodyRef.current?.scrollTo(0, 0);
        headingRef.current?.focus();
    };

    const send = async () => {
        const { comment, ...choices } = answers;
        const survey: SurveySubmission = { ...choices, trigger, sessionLength, libraryName };
        if (comment?.trim()) survey.comment = comment.trim();
        if (Object.keys(choices).length === 0 && !survey.comment) {
            setProblem('empty');
            return;
        }
        setProblem(null);
        setStatus('sending');
        const request = new AbortController();
        requestRef.current = request;
        const timer = setTimeout(() => request.abort(), SEND_TIMEOUT_MS);
        try {
            const res = await fetch('/api/survey', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(survey),
                signal: request.signal,
            });
            if (!res.ok) throw new Error('Survey not saved');
            setStatus('sent');
            onSent();
        } catch {
            setStatus('editing');
            setProblem('failed');
        } finally {
            clearTimeout(timer);
        }
    };

    if (status === 'sent') {
        return (
            <SurveyFrame
                title="Thank you"
                onClose={onClose}
                actions={<Button variant="primary" size="lg" onClick={onClose} autoFocus>Done</Button>}
            >
                <p role="status">Your answers help your library make the kiosk better.</p>
            </SurveyFrame>
        );
    }

    const sending = status === 'sending';
    return (
        <SurveyFrame
            title={trigger === 'exit' ? 'How was your visit?' : 'Quick survey'}
            onClose={onClose}
            actions={
                <>
                    <Button size="lg" className="lk-survey__skip" onClick={onClose}>Skip survey</Button>
                    {step === 1 ? (
                        <Button variant="primary" size="lg" onClick={() => goTo(2)}>Next</Button>
                    ) : (
                        <>
                            <Button variant="quiet" size="lg" onClick={() => goTo(1)} disabled={sending}>Back</Button>
                            <Button variant="primary" size="lg" onClick={send} disabled={sending}>
                                {sending ? 'Sending…' : 'Send answers'}
                            </Button>
                        </>
                    )}
                </>
            }
            notice={
                problem === 'failed' ? (
                    <Notice tone="danger" title="Your answers were not sent">Try again, or skip the survey.</Notice>
                ) : problem === 'empty' ? (
                    <Notice tone="warning" title="There is nothing to send yet">Answer a question, or skip the survey.</Notice>
                ) : closingSoon ? (
                    <Notice tone="info" title="Are you still there?">
                        This survey will close soon. Touch the screen or press a key to keep going.
                    </Notice>
                ) : null
            }
        >
            <div className="lk-survey__body" ref={bodyRef}>
                <p className="lk-survey__lead">
                    {trigger === 'exit' && 'Your session has ended. '}
                    This survey is optional and anonymous. We save the library’s name, never yours.
                    Leave out any question you like.
                </p>
                <h3 className="lk-heading" ref={headingRef} tabIndex={-1}>
                    {step === 1 ? 'Step 1 of 2: You and AI' : 'Step 2 of 2: Your visit'}
                </h3>

                {step === 1 ? (
                    <>
                        <Scale
                            question={QUESTIONS.aiFamiliarity}
                            low="Not familiar"
                            high="Very familiar"
                            value={answers.aiFamiliarity}
                            onChange={(value) => set('aiFamiliarity', value)}
                        />
                        <Scale
                            question={QUESTIONS.kioskUsefulness}
                            low="Not useful"
                            high="Very useful"
                            value={answers.kioskUsefulness}
                            onChange={(value) => set('kioskUsefulness', value)}
                        />
                        <Choices
                            question={QUESTIONS.aiFrequency}
                            options={AI_FREQUENCY}
                            value={answers.aiFrequency}
                            onChange={(value) => set('aiFrequency', value)}
                            stacked
                        />
                        <Choices
                            question={QUESTIONS.increasedInterest}
                            options={YES_NO_UNSURE}
                            value={answers.increasedInterest}
                            onChange={(value) => set('increasedInterest', value)}
                        />
                        <Choices
                            question={QUESTIONS.hasSubscription}
                            options={YES_NO}
                            value={answers.hasSubscription}
                            onChange={(value) => set('hasSubscription', value)}
                        />
                    </>
                ) : (
                    <>
                        <Scale
                            question={QUESTIONS.experienceRating}
                            low="Poor"
                            high="Excellent"
                            value={answers.experienceRating}
                            onChange={(value) => set('experienceRating', value)}
                        />
                        <Choices
                            question={QUESTIONS.completedTasks}
                            options={YES_NO}
                            value={answers.completedTasks}
                            onChange={(value) => set('completedTasks', value)}
                        />
                        {answers.completedTasks && (
                            <Choices
                                question={QUESTIONS.tasksCompleted}
                                options={TASK_COUNTS}
                                value={answers.tasksCompleted}
                                onChange={(value) => set('tasksCompleted', value)}
                            />
                        )}
                        <Choices
                            question={QUESTIONS.usedGuide}
                            options={YES_NO}
                            value={answers.usedGuide}
                            onChange={(value) => set('usedGuide', value)}
                        />
                        {answers.usedGuide && (
                            <Scale
                                question={QUESTIONS.guideHelpfulness}
                                low="Not helpful"
                                high="Very helpful"
                                value={answers.guideHelpfulness}
                                onChange={(value) => set('guideHelpfulness', value)}
                            />
                        )}
                        <Choices
                            question={QUESTIONS.usedBefore}
                            options={YES_NO}
                            value={answers.usedBefore}
                            onChange={(value) => set('usedBefore', value)}
                        />
                        <TextField
                            multiline
                            label={QUESTIONS.comment}
                            hint={`Please leave out names and other personal details. Up to ${COMMENT_MAX_LENGTH} characters.`}
                            rows={3}
                            maxLength={COMMENT_MAX_LENGTH}
                            autoComplete="off"
                            value={answers.comment ?? ''}
                            onChange={(e) => set('comment', e.target.value)}
                        />
                    </>
                )}
            </div>
        </SurveyFrame>
    );
}

function SurveyFrame({ title, actions, notice, onClose, children }: {
    title: string;
    actions: ReactNode;
    notice?: ReactNode;
    onClose: () => void;
    children: ReactNode;
}) {
    return (
        <Dialog open title={title} onClose={onClose} actions={actions} closeOnBackdrop={false} className="lk-survey">
            {children}
            {notice}
        </Dialog>
    );
}
