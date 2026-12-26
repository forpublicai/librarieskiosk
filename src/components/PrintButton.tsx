'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Button from '@/components/ui/Button';

/**
 * Quiet Print button for one reply or picture. The children go on a sheet directly under <body>
 * that only shows on paper, where `@media print` hides everything else.
 */
export default function PrintButton({ children }: { children: ReactNode }) {
    // Counts clicks, so Print still works if the browser never reports the last job as finished.
    const [job, setJob] = useState(0);
    const sheetRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!job) return;
        let cancelled = false;
        const finish = () => setJob(0);
        window.addEventListener('afterprint', finish);
        const images = Array.from(sheetRef.current?.querySelectorAll('img') ?? []);
        Promise.allSettled(images.map(image => image.decode())).then(() => {
            if (!cancelled) window.print();
        });
        return () => {
            cancelled = true;
            window.removeEventListener('afterprint', finish);
        };
    }, [job]);

    return (
        <>
            <Button variant="quiet" icon="print" onClick={() => setJob(n => n + 1)}>Print</Button>
            {job > 0 && createPortal(
                <div ref={sheetRef} className="lk-print" data-theme="light">
                    {children}
                    <p className="lk-print__note">Made with AI. Check important facts.</p>
                </div>,
                document.body,
            )}
        </>
    );
}
