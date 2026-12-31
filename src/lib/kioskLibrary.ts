import 'server-only';
import { prisma } from '@/lib/db';
import { libraryNameToUrlSlug } from '@/lib/library';

export async function libraryForSlug(slug: string | undefined) {
    if (!slug) return undefined;
    const libraries = await prisma.library.findMany({ select: { name: true } });
    return libraries.find(({ name }) => libraryNameToUrlSlug(name) === slug)?.name;
}
