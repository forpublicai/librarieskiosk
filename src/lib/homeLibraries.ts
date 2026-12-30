import 'server-only';
import { prisma } from '@/lib/db';
import { libraryNameToSlug, libraryNameToUrlSlug } from '@/lib/library';
import { getCardSystem } from '@/lib/libraryCard';

/** `account`: a username made at the kiosk. `card`: the library's own card and PIN. */
export type HomeSignInMethod = 'card' | 'account';

export interface HomeLibrary {
    name: string;
    slug: string;
    methods: HomeSignInMethod[];
}

/** Which ways to sign in from home this library has switched on. Usually none. */
export function homeSignInMethods(libraryName: string): HomeSignInMethod[] {
    const chosen = (process.env[`HOME_SIGNIN_${libraryNameToSlug(libraryName)}`] ?? '')
        .split(',')
        .map((method) => method.trim().toLowerCase());
    const methods: HomeSignInMethod[] = [];
    // Never offer a card form that cannot work.
    if (chosen.includes('card') && getCardSystem(libraryName)) methods.push('card');
    if (chosen.includes('account')) methods.push('account');
    return methods;
}

export async function listHomeLibraries(): Promise<HomeLibrary[]> {
    const libraries = await prisma.library.findMany({ select: { name: true }, orderBy: { name: 'asc' } });
    return libraries
        .map(({ name }) => ({ name, slug: libraryNameToUrlSlug(name), methods: homeSignInMethods(name) }))
        .filter(({ methods }) => methods.length > 0);
}
