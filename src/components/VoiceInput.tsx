'use client';

import { useState } from 'react';
import { useAuth } from '@/components/AuthProvider';
import Dialog from '@/components/Dialog';
import Button from '@/components/ui/Button';
import Icon from '@/components/ui/Icon';
import { cx } from '@/components/ui/cx';
import { useVoiceInput } from '@/hooks/useVoiceInput';
import { loadGuestState, saveGuestState } from '@/lib/guestSession';
import { VOICE_SILENCE_MS, voiceInputAllowed } from '@/lib/voiceInput';

// Kept with the guest state, so signing out makes the next patron choose for themselves.
const AGREED_KEY = 'voice_agreed';

interface VoiceInputProps {
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
}

/**
 * The Speak button in the message box. It shows only where the library turned
 * voice input on and the browser can do it without sending the sound anywhere.
 */
export default function VoiceInput({ value, onChange, disabled }: VoiceInputProps) {
    const { user } = useAuth();
    const [asking, setAsking] = useState(false);
    const { supported, phase, message, start, stop } = useVoiceInput({
        allowed: voiceInputAllowed(user?.library),
        active: !disabled,
        value,
        onChange,
    });

    if (!supported) return null;

    const speak = () => {
        if (loadGuestState<boolean>(AGREED_KEY)) start();
        else setAsking(true);
    };
    const agree = () => {
        saveGuestState(AGREED_KEY, true);
        setAsking(false);
        start();
    };
    const on = phase !== 'off';

    return (
        <>
            {on ? (
                <Button className="lk-voice" icon="stop" onClick={stop}>{phase === 'preparing' ? 'Cancel' : 'Stop listening'}</Button>
            ) : (
                <Button className="lk-voice" icon="mic" variant="quiet" disabled={disabled} onClick={speak}>Speak</Button>
            )}
            <p className={cx('lk-voice__status', on && 'lk-voice__status--on')} role="status">
                {phase === 'preparing' && 'Getting ready. The first time on a computer can take a minute.'}
                {phase === 'listening' && <><Icon name="mic" /> The microphone is on. Your words appear in the box.</>}
                {!on && message}
            </p>
            <Dialog
                open={asking}
                title="Speak instead of typing?"
                onClose={() => setAsking(false)}
                actions={<>
                    <Button onClick={() => setAsking(false)}>Type instead</Button>
                    <Button variant="primary" icon="mic" onClick={agree}>Turn on microphone</Button>
                </>}
            >
                <div className="lk-voice__points">
                    <p>Talk, and your words appear in the box. You can change them before you send.</p>
                    <p>This computer turns the sound into words. The sound is not saved, and it does not leave this computer. Words you send are handled like words you type.</p>
                    <p>The microphone can also hear people near you. It goes off when you press Stop listening, when you send, or after {VOICE_SILENCE_MS / 1000} quiet seconds.</p>
                </div>
            </Dialog>
        </>
    );
}
