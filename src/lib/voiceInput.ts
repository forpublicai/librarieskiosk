import { libraryNameToUrlSlug, normalizeSlug } from '@/lib/library';

/**
 * Voice input: speech becomes text on the kiosk itself, through the browser's
 * on-device speech recognition. See ai/ARCHITECTURE.md §7.2.
 */

export const VOICE_LANGUAGE = 'en-US';

/** Quiet this long turns the microphone off, so a kiosk nobody is using is never listening. */
export const VOICE_SILENCE_MS = 10_000;

/** The longest the microphone stays on after one press, even in a noisy room. */
export const VOICE_MAX_MS = 2 * 60_000;

export type LocalAvailability = 'unavailable' | 'downloadable' | 'downloading' | 'available';

interface SpeechOptions {
    langs: string[];
    processLocally: boolean;
    quality?: 'command' | 'dictation' | 'conversation';
}

/** The part of the Web Speech API used here. TypeScript does not ship these types yet. */
export interface LocalRecognition {
    lang: string;
    continuous: boolean;
    interimResults: boolean;
    processLocally: boolean;
    onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
    onerror: ((event: { error: string }) => void) | null;
    onend: (() => void) | null;
    start(): void;
    stop(): void;
    abort(): void;
}

export interface LocalRecognizer {
    new (): LocalRecognition;
    available(options: SpeechOptions): Promise<LocalAvailability>;
    install(options: SpeechOptions): Promise<boolean>;
}

export const SPEECH_OPTIONS: SpeechOptions = {
    langs: [VOICE_LANGUAGE],
    processLocally: true,
    quality: 'dictation',
};

/** Libraries are listed by URL slug, separated by commas. Empty means off everywhere. */
export function voiceInputAllowed(
    library: string | undefined,
    libraries = process.env.NEXT_PUBLIC_VOICE_INPUT_LIBRARIES ?? '',
): boolean {
    if (!library) return false;
    const slug = libraryNameToUrlSlug(library);
    return slug !== '' && libraries.split(',').some((entry) => normalizeSlug(entry).toLowerCase() === slug);
}

interface BrowserScope {
    SpeechRecognition?: LocalRecognizer;
    navigator?: { userAgentData?: { brands: { brand: string }[] } };
}

/**
 * The browser's recognizer, only if it can be told to stay on this device.
 * Older browsers ignore `processLocally` and send the sound to a server, so
 * they get no voice input at all.
 *
 * Only Google Chrome is accepted. Other Chromium browsers can show the same API
 * without the part behind it, and there even calling `available()` can crash the
 * page (headless Chromium, and Electron before its fix: electron/electron#52955).
 */
export function localRecognizer(scope: object): LocalRecognizer | null {
    const { SpeechRecognition: Recognizer, navigator } = scope as BrowserScope;
    if (!navigator?.userAgentData?.brands.some(({ brand }) => brand === 'Google Chrome')) return null;
    if (!Recognizer || !('processLocally' in Recognizer.prototype)) return null;
    if (typeof Recognizer.available !== 'function' || typeof Recognizer.install !== 'function') return null;
    return Recognizer;
}

/** All words heard since the microphone went on, with the latest guesses at the end. */
export function heardText(results: ArrayLike<ArrayLike<{ transcript: string }>>): string {
    return Array.from(results, (result) => result[0]?.transcript.trim() ?? '').filter(Boolean).join(' ');
}

/** Adds spoken words after what is already in the box. */
export function appendSpeech(text: string, heard: string): string {
    if (!heard) return text;
    return !text || /\s$/.test(text) ? text + heard : `${text} ${heard}`;
}

/** What to tell the patron. null when there is nothing to say. */
export function voiceErrorMessage(error: string): string | null {
    if (error === 'aborted') return null;
    if (error === 'no-speech') return 'No words were heard. Press Speak to try again.';
    if (error === 'not-allowed' || error === 'audio-capture') {
        return 'The microphone is not available on this computer. You can type instead, or ask a librarian.';
    }
    return 'Speaking is not working right now. You can type instead.';
}
