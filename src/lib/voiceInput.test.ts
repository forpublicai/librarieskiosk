import { describe, expect, it } from 'vitest';
import { appendSpeech, heardText, localRecognizer, voiceErrorMessage, voiceInputAllowed } from './voiceInput';

describe('voiceInputAllowed', () => {
    it('is off unless the library is listed', () => {
        expect(voiceInputAllowed('Pottsboro, TX')).toBe(false);
        expect(voiceInputAllowed('Pottsboro, TX', '')).toBe(false);
        expect(voiceInputAllowed('Pottsboro, TX', 'public_ai')).toBe(false);
        expect(voiceInputAllowed(undefined, 'public_ai')).toBe(false);
        expect(voiceInputAllowed('', ',')).toBe(false);
    });

    it('matches slugs in any case, with spaces around them', () => {
        expect(voiceInputAllowed('Pottsboro, TX', 'public_ai, POTTSBORO_TX')).toBe(true);
        expect(voiceInputAllowed('Public AI', 'public_ai,pottsboro_tx')).toBe(true);
    });
});

describe('localRecognizer', () => {
    const recognizer = (local: boolean, statics: object) => {
        class Recognizer {}
        if (local) Object.defineProperty(Recognizer.prototype, 'processLocally', { value: false, writable: true });
        return Object.assign(Recognizer, statics);
    };
    const statics = { available: async () => 'available', install: async () => true };

    it('accepts a browser that can keep speech on the device', () => {
        const SpeechRecognition = recognizer(true, statics);
        expect(localRecognizer({ SpeechRecognition })).toBe(SpeechRecognition);
    });

    it('refuses browsers that would send the sound to a server', () => {
        expect(localRecognizer({})).toBeNull();
        expect(localRecognizer({ webkitSpeechRecognition: recognizer(true, statics) })).toBeNull();
        expect(localRecognizer({ SpeechRecognition: recognizer(false, statics) })).toBeNull();
        expect(localRecognizer({ SpeechRecognition: recognizer(true, {}) })).toBeNull();
    });
});

describe('spoken text', () => {
    it('joins what was heard and adds it after the text in the box', () => {
        const heard = heardText([[{ transcript: 'dear landlord' }], [{ transcript: ' the heat' }], []]);
        expect(heard).toBe('dear landlord the heat');
        expect(appendSpeech('', heard)).toBe('dear landlord the heat');
        expect(appendSpeech('Write:', 'hello')).toBe('Write: hello');
        expect(appendSpeech('Write:\n', 'hello')).toBe('Write:\nhello');
        expect(appendSpeech('Write:', '')).toBe('Write:');
    });

    it('says what to do next when something goes wrong', () => {
        expect(voiceErrorMessage('aborted')).toBeNull();
        expect(voiceErrorMessage('no-speech')).toContain('Press Speak');
        for (const error of ['not-allowed', 'audio-capture', 'service-not-allowed', 'network']) {
            expect(voiceErrorMessage(error)).toContain('type instead');
        }
    });
});
