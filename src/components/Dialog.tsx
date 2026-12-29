'use client';

import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import IconButton from '@/components/ui/IconButton';
import { cx } from '@/components/ui/cx';

interface DialogProps {
    open: boolean;
    title: string;
    onClose: () => void;
    children: ReactNode;
    /** Buttons at the bottom. One primary at most. */
    actions?: ReactNode;
    /** Set false when a stray tap outside would lose what the patron filled in. */
    closeOnBackdrop?: boolean;
    className?: string;
    /** An urgent message with one answer: read out in full, and no Close icon beside its button. */
    alert?: boolean;
}

/**
 * A modal dialog on the native <dialog> element: it keeps focus inside,
 * closes on Escape and gives focus back to the button that opened it.
 * Not in the locked system; it follows the brand book (radius-lg, shadow-lg).
 */
export default function Dialog({ open, title, onClose, children, actions, closeOnBackdrop = true, className, alert }: DialogProps) {
    const ref = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const bodyId = useId();

    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        if (open && !el.open) el.showModal();
        if (!open && el.open) el.close();
    }, [open]);

    // Removing an open <dialog> does not give focus back; closing it first does.
    useLayoutEffect(() => {
        const el = ref.current;
        return () => el?.close();
    }, []);

    return (
        <dialog
            ref={ref}
            className={cx('lk-dialog', className)}
            role={alert ? 'alertdialog' : undefined}
            aria-labelledby={titleId}
            aria-describedby={alert ? bodyId : undefined}
            onCancel={(e) => { e.preventDefault(); onClose(); }}
            onClick={(e) => { if (closeOnBackdrop && e.target === e.currentTarget) onClose(); }}
        >
            {open && (
                <div className="lk-dialog__inner">
                    <div className="lk-dialog__head">
                        <h2 id={titleId} className="lk-title">{title}</h2>
                        {!alert && <IconButton icon="close" label="Close" onClick={onClose} />}
                    </div>
                    {alert ? <p id={bodyId}>{children}</p> : children}
                    {actions && <div className="lk-dialog__actions">{actions}</div>}
                </div>
            )}
        </dialog>
    );
}
