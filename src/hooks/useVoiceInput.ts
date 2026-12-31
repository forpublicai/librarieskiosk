import { useCallback, useEffect, useRef, useState } from 'react';
import {
    appendSpeech,
    heardText,
    localRecognizer,
    SPEECH_OPTIONS,
    VOICE_LANGUAGE,
    VOICE_MAX_MS,
    VOICE_SILENCE_MS,
    voiceErrorMessage,
    type LocalRecognition,
} from '@/lib/voiceInput';

export type VoicePhase = 'off' | 'preparing' | 'listening';

interface VoiceInputOptions {
    /** The library allows voice input. */
    allowed: boolean;
    /** The box can take text now. When it can't, the microphone goes off. */
    active: boolean;
    value: string;
    onChange: (value: string) => void;
}

/**
 * Writes speech into a text box while the patron talks, using only on-device
 * recognition. The microphone goes off on Stop, on silence, at the time limit,
 * when the page is hidden or left, and when anything else changes the text
 * (typing, sending, picking an example).
 */
export function useVoiceInput({ allowed, active, value, onChange }: VoiceInputOptions) {
    const [supported, setSupported] = useState(false);
    const [phase, setPhase] = useState<VoicePhase>('off');
    const [message, setMessage] = useState<string | null>(null);
    // `written` starts with the text now in the box, then what this session wrote that is not shown yet.
    const sessionRef = useRef<{ recognition: LocalRecognition; written: string[] } | null>(null);
    // Goes up on every start and cancel, so a late answer from the browser can't turn the microphone on.
    const attemptRef = useRef(0);
    const timersRef = useRef<{ silence?: number; limit?: number }>({});
    const boxRef = useRef({ value, onChange });

    useEffect(() => {
        const Recognizer = allowed ? localRecognizer(window) : null;
        if (!Recognizer) return;
        let current = true;
        Recognizer.available(SPEECH_OPTIONS)
            .then((status) => { if (current) setSupported(status !== 'unavailable'); })
            .catch(() => { /* no on-device speech here: the button stays hidden */ });
        return () => { current = false; };
    }, [allowed]);

    /** Microphone off at once. Nothing more is written. */
    const cancel = useCallback(() => {
        attemptRef.current++;
        window.clearTimeout(timersRef.current.silence);
        window.clearTimeout(timersRef.current.limit);
        const session = sessionRef.current;
        sessionRef.current = null;
        session?.recognition.abort();
        setPhase('off');
    }, []);

    /** Microphone off. The last words may still settle in the box. */
    const stop = useCallback(() => {
        const session = sessionRef.current;
        if (!session) {
            cancel();
            return;
        }
        window.clearTimeout(timersRef.current.silence);
        window.clearTimeout(timersRef.current.limit);
        session.recognition.stop();
        setPhase('off');
    }, [cancel]);

    useEffect(() => {
        boxRef.current = { value, onChange };
        const session = sessionRef.current;
        if (!session) return;
        const shown = session.written.indexOf(value);
        if (shown < 0) cancel();
        else session.written = session.written.slice(shown);
    }, [value, onChange, cancel]);

    useEffect(() => {
        if (!active) cancel();
    }, [active, cancel]);

    useEffect(() => {
        const onHide = () => { if (document.hidden) cancel(); };
        document.addEventListener('visibilitychange', onHide);
        return () => {
            document.removeEventListener('visibilitychange', onHide);
            cancel();
        };
    }, [cancel]);

    const listen = (recognition: LocalRecognition) => {
        const before = boxRef.current.value;
        const session = { recognition, written: [before] };
        const waitForWords = () => {
            window.clearTimeout(timersRef.current.silence);
            timersRef.current.silence = window.setTimeout(stop, VOICE_SILENCE_MS);
        };
        recognition.lang = VOICE_LANGUAGE;
        recognition.continuous = true;
        recognition.interimResults = true;
        // Never remove: without it the browser may send the sound to a server.
        recognition.processLocally = true;
        recognition.onresult = ({ results }) => {
            if (sessionRef.current !== session) return;
            const next = appendSpeech(before, heardText(results));
            if (next === session.written.at(-1)) return;
            waitForWords();
            session.written.push(next);
            boxRef.current.onChange(next);
        };
        recognition.onerror = ({ error }) => {
            if (sessionRef.current !== session) return;
            setMessage(voiceErrorMessage(error));
        };
        recognition.onend = () => {
            if (sessionRef.current === session) cancel();
        };
        sessionRef.current = session;
        recognition.start();
        waitForWords();
        timersRef.current.limit = window.setTimeout(stop, VOICE_MAX_MS);
        setPhase('listening');
    };

    const start = async () => {
        const Recognizer = localRecognizer(window);
        if (!Recognizer || !active) return;
        cancel();
        const attempt = attemptRef.current;
        setMessage(null);
        setPhase('preparing');
        try {
            // The first press on a computer downloads the speech model. After that this is instant.
            const status = await Recognizer.available(SPEECH_OPTIONS);
            const ready = status === 'available'
                || (status !== 'unavailable' && await Recognizer.install(SPEECH_OPTIONS));
            if (attempt !== attemptRef.current) return;
            if (!ready) throw new Error('On-device speech is not ready');
            listen(new Recognizer());
        } catch {
            if (attempt !== attemptRef.current) return;
            cancel();
            setMessage(voiceErrorMessage('service-not-allowed'));
        }
    };

    return { supported, phase, message, start, stop };
}
