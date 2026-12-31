'use client';

import { useId, useState } from 'react';
import Button from '@/components/ui/Button';
import Notice from '@/components/ui/Notice';

const notes = {
    number: 'This may be a card, bank or ID number. It is OK to send just the last 4 digits.',
    secret: 'This may be a password or secret code. It is safer to take it out.',
    warn: 'This has personal details, like a name or address. You can take them out, or send it anyway.',
    hold: 'We could not check this for private details. You can still send it.',
};

const editOnly = {
    number: 'This looks like a card, bank or ID number. To stay safe, type only the last 4 digits.',
    secret: 'This looks like a password or secret code. To stay safe, please take it out.',
};

type Warning = { privacy: keyof typeof notes; canSendAnyway: true }
    | { privacy: keyof typeof editOnly; canSendAnyway: false };

export function usePromptPrivacy() {
    const [warning, setWarning] = useState<Warning | null>(null);
    const id = useId();

    function clear() {
        setWarning(null);
    }

    function headers(sendAnyway: boolean): Record<string, string> {
        clear();
        return sendAnyway ? { 'x-privacy-confirmed': '1' } : {};
    }

    function stopped(data: Warning) {
        if (!Object.hasOwn(notes, data.privacy)) return false;
        setWarning(data);
        return true;
    }

    function notice(resend: () => void, inputId = 'lk-composer') {
        if (!warning) return null;
        const { privacy, canSendAnyway } = warning;
        const edit = () => {
            clear();
            document.getElementById(inputId)?.focus();
        };
        return (
            <Notice className="lk-privacy" tone={canSendAnyway ? 'warning' : 'danger'} action={
                <>
                    <Button autoFocus aria-describedby={id} onClick={edit}>Edit</Button>
                    {canSendAnyway && <Button aria-describedby={id} onClick={() => { edit(); resend(); }}>Send anyway</Button>}
                </>
            }>
                <span id={id}>{canSendAnyway ? notes[privacy] : editOnly[privacy]}</span>
            </Notice>
        );
    }

    return { headers, stopped, clear, notice };
}
