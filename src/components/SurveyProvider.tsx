'use client';

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/components/AuthProvider';
import SurveyDialog from '@/components/SurveyDialog';
import Button from '@/components/ui/Button';
import { readSessionClaims } from '@/lib/sessionClaims';
import { loadGuestState, saveGuestState } from '@/lib/guestSession';
import {
    SESSION_STARTED_KEY,
    sessionElapsedMs,
    sessionLengthBucket,
    shouldOfferExitSurvey,
    type SessionLength,
    type SurveyTrigger,
} from '@/lib/survey';

interface OpenSurvey {
    trigger: SurveyTrigger;
    sessionLength?: SessionLength;
    libraryName?: string;
    /** The session it was opened in. When that session ends, the survey closes. */
    token: string | null;
}

interface SurveyContextType {
    /** Sign out, then offer the survey if the visit was long enough. */
    endSession: () => Promise<void>;
}

const SurveyContext = createContext<SurveyContextType | null>(null);

// Lives with the guest state, so logout clears it for everyone.
const SENT_KEY = 'survey_sent';

const elapsedNow = () => sessionElapsedMs(localStorage.getItem(SESSION_STARTED_KEY), Date.now());

/** The floating survey button and the survey offered after a patron ends a session. */
export function SurveyProvider({ children }: { children: ReactNode }) {
    const { user, token, isLoading, logout } = useAuth();
    const pathname = usePathname();
    const [survey, setSurvey] = useState<OpenSurvey | null>(null);
    const endingRef = useRef(false);

    const libraryName = user?.library;
    // The questions are about the kiosk, so people at home are not asked.
    const isHome = pathname === '/signin' || readSessionClaims(token).home;
    const isStaff = user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN';

    const endSession = useCallback(async () => {
        if (endingRef.current) return;
        endingRef.current = true;
        try {
            const elapsed = elapsedNow();
            const offer = !isStaff && !isHome && shouldOfferExitSurvey(elapsed) && !loadGuestState<boolean>(SENT_KEY);
            // Wipe the session first. The survey then opens over the sign-in page,
            // so nothing of this visit is left if the patron walks away from it.
            await logout();
            // This callback still holds the library name from before the wipe.
            if (offer) setSurvey({ trigger: 'exit', sessionLength: sessionLengthBucket(elapsed), libraryName, token: null });
        } finally {
            endingRef.current = false;
        }
    }, [isStaff, isHome, libraryName, logout]);

    const open = survey !== null && survey.token === token;
    const showButton = !isLoading && !isStaff && !isHome && !pathname.startsWith('/admin');

    return (
        <SurveyContext.Provider value={{ endSession }}>
            {children}
            {showButton && (
                <Button
                    className="lk-survey-btn"
                    icon="survey"
                    aria-haspopup="dialog"
                    onClick={() => setSurvey({ trigger: 'button', sessionLength: sessionLengthBucket(elapsedNow()), libraryName, token })}
                >
                    Quick survey
                </Button>
            )}
            <SurveyDialog
                open={open}
                trigger={survey?.trigger ?? 'button'}
                sessionLength={survey?.sessionLength}
                libraryName={survey?.libraryName}
                onSent={() => { if (token) saveGuestState(SENT_KEY, true); }}
                onClose={() => setSurvey(null)}
            />
        </SurveyContext.Provider>
    );
}

export function useSurvey() {
    const ctx = useContext(SurveyContext);
    if (!ctx) throw new Error('useSurvey must be used within SurveyProvider');
    return ctx;
}
