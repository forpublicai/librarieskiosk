'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import AuthLogo from '@/components/AuthLogo';
import { useAuth } from '@/components/AuthProvider';
import FloatingThemeToggle from '@/components/FloatingThemeToggle';
import Tabs from '@/components/Tabs';
import Button from '@/components/ui/Button';
import Notice from '@/components/ui/Notice';
import TextField from '@/components/ui/TextField';
import type { HomeLibrary, HomeSignInMethod } from '@/lib/homeLibraries';

const METHOD_LABELS: Record<HomeSignInMethod, string> = { card: 'Library card', account: 'Kiosk account' };

interface SignInFormProps {
    libraries: HomeLibrary[];
    /** From the link or the last visit. */
    initialSlug: string | null;
}

export default function SignInForm({ libraries, initialSlug }: SignInFormProps) {
    const { user } = useAuth();
    const router = useRouter();
    const [slug, setSlug] = useState(initialSlug);
    const library = libraries.find((l) => l.slug === slug);

    useEffect(() => {
        if (user) router.push('/dashboard');
    }, [user, router]);

    if (user) return null;

    return (
        <div className="lk-auth-single">
            <FloatingThemeToggle />
            <main className="lk-auth-single__inner">
                <AuthLogo href="/signin" />
                {library
                    ? <Credentials key={library.slug} library={library} onChangeLibrary={() => setSlug(null)} />
                    : <LibraryPicker libraries={libraries} onPick={setSlug} />}
            </main>
        </div>
    );
}

function LibraryPicker({ libraries, onPick }: { libraries: HomeLibrary[]; onPick: (slug: string) => void }) {
    const [search, setSearch] = useState('');
    const words = search.toLowerCase().split(/[\s,]+/).filter(Boolean);
    const found = libraries.filter(({ name }) => words.every((word) => name.toLowerCase().includes(word)));

    return (
        <>
            <div>
                <h1 className="lk-title">Find your library</h1>
                <p className="lk-fine" style={{ marginTop: 'var(--space-2)' }}>
                    Chat, make pictures, music and video, or write code. Your library makes it free.
                </p>
            </div>
            {libraries.length === 0 ? (
                <Notice title="No library has opened this yet">You can still use the kiosk at your library.</Notice>
            ) : (
                <>
                    <TextField
                        id="library-search"
                        label="Library, city or state"
                        type="search"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        autoComplete="off"
                    />
                    <ul className="lk-picker" aria-label="Libraries">
                        {found.map(({ name, slug }) => (
                            <li key={slug}>
                                <Button block size="lg" onClick={() => onPick(slug)}>{name}</Button>
                            </li>
                        ))}
                    </ul>
                    <p role="status" className="lk-fine">
                        {found.length === 0 ? 'No match. Your library may not offer this yet, so please ask them.' : ''}
                    </p>
                </>
            )}
        </>
    );
}

function Credentials({ library, onChangeLibrary }: { library: HomeLibrary; onChangeLibrary: () => void }) {
    const { acceptSession } = useAuth();
    const [method, setMethod] = useState(library.methods[0]);
    const [name, setName] = useState('');
    const [secret, setSecret] = useState('');
    const [remember, setRemember] = useState(false);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const isCard = method === 'card';

    const changeMethod = (next: HomeSignInMethod) => {
        setMethod(next);
        setName('');
        setSecret('');
        setError('');
    };

    const handleSubmit = async (e: FormEvent) => {
        e.preventDefault();
        setError('');
        setLoading(true);
        try {
            const res = await fetch('/api/auth/home', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    library: library.slug,
                    method,
                    remember,
                    ...(isCard ? { cardNumber: name, pin: secret } : { username: name, password: secret }),
                }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Please try again.');
            acceptSession(data);
        } catch (err) {
            setSecret('');
            setError(err instanceof Error ? err.message : 'Please try again.');
        } finally {
            setLoading(false);
        }
    };

    return (
        <>
            <div>
                <h1 className="lk-title">{library.name}</h1>
                <Button variant="quiet" icon="back" className="lk-picker__back" onClick={onChangeLibrary}>
                    Choose a different library
                </Button>
            </div>

            {library.methods.length > 1 && (
                <Tabs<HomeSignInMethod>
                    label="How to sign in"
                    value={method}
                    onChange={changeMethod}
                    items={library.methods.map((id) => ({ id, label: METHOD_LABELS[id] }))}
                />
            )}

            {error && <Notice tone="danger" title="You could not sign in">{error}</Notice>}

            <form
                className="lk-form"
                onSubmit={handleSubmit}
                {...(library.methods.length > 1 && {
                    id: `panel-${method}`, role: 'tabpanel', 'aria-labelledby': `tab-${method}`,
                })}
            >
                <TextField
                    key={`${method}-name`}
                    id="sign-in-name"
                    label={isCard ? 'Library card number' : 'Username'}
                    hint={isCard ? 'The number under the barcode on your card.' : 'The account you made at the library kiosk.'}
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                />
                <TextField
                    key={`${method}-secret`}
                    id="sign-in-secret"
                    label={isCard ? 'PIN' : 'Password'}
                    hint={isCard ? 'The PIN or password you use for your library account. We never store it.' : undefined}
                    type="password"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    autoComplete="current-password"
                    required
                />
                <label className="lk-check">
                    <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                    <span>
                        This is my own device. Keep me signed in for 14 days.
                    </span>
                </label>
                <Button variant="primary" size="lg" block type="submit" disabled={loading || !name || !secret}>
                    {loading ? 'Checking…' : 'Sign in'}
                </Button>
            </form>
            {!isCard && (
                <p className="lk-fine">No account yet? Make one at the kiosk in your library, then come back here.</p>
            )}
        </>
    );
}
