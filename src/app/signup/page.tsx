import { cookies } from 'next/headers';
import { prisma } from '@/lib/db';
import { kioskSlug } from '@/lib/kioskAccess';
import { libraryForSlug } from '@/lib/kioskLibrary';
import SignupForm from './SignupForm';

export default async function SignupPage() {
    const slug = await kioskSlug(await cookies());
    if (!slug) {
        const libraries = await prisma.library.findMany({ select: { name: true }, orderBy: { name: 'asc' } });
        return <SignupForm libraries={libraries.map(({ name }) => name)} />;
    }

    const library = await libraryForSlug(slug);
    if (!library) return <p>This kiosk’s library is unavailable. Please ask a librarian.</p>;
    return <SignupForm libraries={[library]} fixedLibrary={library} />;
}
