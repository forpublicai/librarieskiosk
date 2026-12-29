import { useEffect, useState } from 'react';
import type { LibraryResources } from '@/lib/libraryResources';

export type LoadedResources = LibraryResources & { library: string | null };

/**
 * Load the Resources page of the signed-in account's library, or of this
 * kiosk's library when no one is signed in. Pass `ready` once sign-in is known.
 */
export function useLibraryResources(token: string | null, ready = true) {
    const [resources, setResources] = useState<LoadedResources>();
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        if (!ready) return;
        const controller = new AbortController();
        fetch('/api/resources', {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            signal: controller.signal,
        })
            .then(async (response) => {
                if (!response.ok) throw new Error('Could not load resources');
                const loaded = await response.json();
                if (controller.signal.aborted) return;
                setResources(loaded);
                setFailed(false);
            })
            .catch(() => { if (!controller.signal.aborted) setFailed(true); });
        return () => controller.abort();
    }, [token, ready]);

    return { resources, failed };
}
