import Dialog from '@/components/Dialog';
import Button from '@/components/ui/Button';

interface IdleWarningProps {
    /** null hides the warning. */
    secondsLeft: number | null;
    onKeepGoing: () => void;
}

/** Every way out of this dialog (the button, Escape, a click outside) keeps the session. */
export default function IdleWarning({ secondsLeft, onKeepGoing }: IdleWarningProps) {
    const ending = secondsLeft === 0;
    return (
        <Dialog
            alert
            open={secondsLeft !== null}
            title="Are you still there?"
            onClose={onKeepGoing}
            actions={!ending && <Button variant="primary" size="lg" block onClick={onKeepGoing}>Keep going</Button>}
        >
            {ending
                ? 'Ending your session…'
                : `Your session ends in ${secondsLeft} ${secondsLeft === 1 ? 'second' : 'seconds'}. Then this screen is cleared to protect your privacy.`}
        </Dialog>
    );
}
