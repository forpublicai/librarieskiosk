'use client';

import { useState, type FormEvent } from 'react';
import Button from '@/components/ui/Button';
import Notice from '@/components/ui/Notice';
import Spinner from '@/components/ui/Spinner';
import TextField from '@/components/ui/TextField';
import { useLibraryResources, type LoadedResources } from '@/hooks/useLibraryResources';
import {
    MAX_RESOURCE_LINKS,
    RESOURCE_LIMITS,
    checkResourceLink,
    isBlankLink,
    type LinkErrors,
    type ResourceLink,
} from '@/lib/libraryResources';

const BLANK: ResourceLink = { title: '', description: '', url: '' };

type Status = { tone: 'success' | 'danger'; text: string };

/** Library admin: the notice and links on this library's Resources page. */
export default function ResourcesEditor({ token }: { token: string }) {
    const { resources, failed } = useLibraryResources(token);
    if (failed) {
        return <Notice tone="danger" title="The resources did not load">Reopen this tab to try again.</Notice>;
    }
    if (!resources) return <Spinner label="Loading…" />;
    return <ResourcesForm token={token} loaded={resources} />;
}

function ResourcesForm({ token, loaded }: { token: string; loaded: LoadedResources }) {
    const [notice, setNotice] = useState(loaded.notice);
    const [links, setLinks] = useState(loaded.links);
    const [errors, setErrors] = useState<LinkErrors[]>([]);
    const [status, setStatus] = useState<Status | null>(null);
    const [saving, setSaving] = useState(false);

    const edit = (next: ResourceLink[]) => {
        setLinks(next);
        setErrors([]);
        setStatus(null);
    };
    const setField = (index: number, field: keyof ResourceLink, value: string) =>
        edit(links.map((link, i) => (i === index ? { ...link, [field]: value } : link)));

    const save = async (event: FormEvent) => {
        event.preventDefault();
        const filled = links.filter((link) => !isBlankLink(link));
        const found = filled.map(checkResourceLink);
        setLinks(filled);
        setErrors(found);
        if (found.some((e) => Object.keys(e).length)) {
            setStatus({ tone: 'danger', text: 'Nothing was saved. Fix the marked fields and try again.' });
            return;
        }
        setSaving(true);
        setStatus(null);
        try {
            const response = await fetch('/api/resources', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ library: loaded.library, notice, links: filled }),
            });
            const data = await response.json();
            if (response.ok) {
                setNotice(data.notice);
                setLinks(data.links);
                setStatus({ tone: 'success', text: 'Saved. Patrons see the new Resources page now.' });
            } else {
                setStatus({ tone: 'danger', text: data.error || 'The resources were not saved. Please try again.' });
            }
        } catch {
            setStatus({ tone: 'danger', text: 'The resources were not saved. Please try again.' });
        } finally {
            setSaving(false);
        }
    };

    return (
        <form className="lk-form lk-resources__form" onSubmit={save} noValidate>
            <p>Patrons see this on the Resources page, which opens from Sign in and Home. Each link gets a QR code for their phone.</p>

            <TextField
                multiline
                label="Notice"
                hint={`A short message at the top of the page. Up to ${RESOURCE_LIMITS.notice} characters. Leave it blank for none.`}
                maxLength={RESOURCE_LIMITS.notice}
                value={notice}
                onChange={(e) => { setNotice(e.target.value); setStatus(null); }}
            />

            {links.map((link, i) => (
                <fieldset key={i} className="lk-resources__link">
                    <legend className="lk-heading">Link {i + 1}</legend>
                    <TextField
                        label="Title"
                        maxLength={RESOURCE_LIMITS.title}
                        value={link.title}
                        error={errors[i]?.title}
                        onChange={(e) => setField(i, 'title', e.target.value)}
                    />
                    <TextField
                        label="Description (optional)"
                        maxLength={RESOURCE_LIMITS.description}
                        value={link.description}
                        error={errors[i]?.description}
                        onChange={(e) => setField(i, 'description', e.target.value)}
                    />
                    <TextField
                        label="Web address"
                        type="url"
                        inputMode="url"
                        placeholder="https://"
                        value={link.url}
                        error={errors[i]?.url}
                        onChange={(e) => setField(i, 'url', e.target.value)}
                    />
                    <div className="lk-row-actions">
                        <Button variant="danger" onClick={() => edit(links.filter((_, j) => j !== i))}>
                            Remove link {i + 1}
                        </Button>
                    </div>
                </fieldset>
            ))}

            <div className="lk-row-actions">
                {links.length < MAX_RESOURCE_LINKS && (
                    <Button icon="plus" onClick={() => edit([...links, BLANK])}>Add a link</Button>
                )}
                <Button type="submit" variant="primary" disabled={saving}>{saving ? 'Saving…' : 'Save resources'}</Button>
            </div>
            {status && <Notice tone={status.tone}>{status.text}</Notice>}
        </form>
    );
}
