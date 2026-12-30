import { NextRequest, NextResponse } from 'next/server';
import { withSurveyLibrary } from '@/lib/surveyLibrary';
import { KIOSK_ACCESS_COOKIE } from '@/lib/kioskAccess';
import { libraryForSlug } from '@/lib/kioskLibrary';
import { KIOSK_LIBRARY_COOKIE, libraryNameToUrlSlug } from '@/lib/library';

export const dynamic = 'force-dynamic';

// Middleware has already signed the start URL's scope. This redirect never changes it.
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ slug: string }> }
) {
    const { slug } = await params;
    const library = await libraryForSlug(libraryNameToUrlSlug(slug));
    const response = library
        ? NextResponse.redirect(new URL('/', request.url))
        : new NextResponse('Unknown library', { status: 404 });
    if (!library) response.cookies.delete(KIOSK_ACCESS_COOKIE);
    response.cookies.delete(KIOSK_LIBRARY_COOKIE);
    if (library && !request.cookies.has(KIOSK_ACCESS_COOKIE)) {
        return withSurveyLibrary(response, library, 'kiosk');
    }
    return response;
}
