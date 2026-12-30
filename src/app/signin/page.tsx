import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { HOME_LIBRARY_COOKIE, isHomeAccessEnabled } from '@/lib/homeAccess';
import { listHomeLibraries } from '@/lib/homeLibraries';
import { normalizeSlug } from '@/lib/library';
import SignInForm from './SignInForm';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Sign in from home | Public AI Libraries Project' };

/** A library can link straight to its own form: /signin?library=pottsboro_tx */
export default async function HomeSignInPage({ searchParams }: { searchParams: Promise<{ library?: string | string[] }> }) {
    if (!isHomeAccessEnabled()) notFound();
    const { library } = await searchParams;
    const wanted = library ?? (await cookies()).get(HOME_LIBRARY_COOKIE)?.value;
    const slug = typeof wanted === 'string' ? normalizeSlug(wanted).toLowerCase() : '';
    const libraries = await listHomeLibraries();
    return <SignInForm libraries={libraries} initialSlug={libraries.some((l) => l.slug === slug) ? slug : null} />;
}
