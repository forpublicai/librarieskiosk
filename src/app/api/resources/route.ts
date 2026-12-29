export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin, requireAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { KIOSK_LIBRARY_COOKIE, libraryNameToSlug, normalizeSlug } from '@/lib/library';
import { cleanLinks, parseLibraryResources } from '@/lib/libraryResources';

/** The signed-in account's library, or else the library this kiosk is set up for. */
async function libraryToShow(request: NextRequest): Promise<string | undefined> {
    if (request.headers.has('Authorization')) {
        const authResult = await requireAuth(request);
        if (isAuthResult(authResult)) {
            const account = await prisma.user.findUnique({
                where: { id: authResult.user.userId },
                select: { library: true },
            });
            return account?.library;
        }
    }
    const slug = normalizeSlug(request.cookies.get(KIOSK_LIBRARY_COOKIE)?.value ?? '');
    if (!slug) return undefined;
    const libraries = await prisma.library.findMany({ select: { name: true } });
    return libraries.find(({ name }) => libraryNameToSlug(name) === slug)?.name;
}

// GET /api/resources: what the Resources page shows. Patrons can open that page
// before they sign in, so this needs no account.
export async function GET(request: NextRequest) {
    try {
        const name = await libraryToShow(request);
        const library = name === undefined ? null : await prisma.library.findUnique({
            where: { name },
            select: { name: true, resources: { select: { notice: true, links: true } } },
        });
        return NextResponse.json({
            library: library?.name ?? null,
            notice: library?.resources?.notice ?? '',
            links: cleanLinks(library?.resources?.links),
        });
    } catch (error) {
        console.error('Load resources error:', error);
        return NextResponse.json({ error: 'Failed to load resources' }, { status: 500 });
    }
}

// PUT /api/resources: an admin replaces their own library's notice and links.
export async function PUT(request: NextRequest) {
    const authResult = await requireAdmin(request);
    if (!isAuthResult(authResult)) return authResult;

    try {
        // The database decides which library this is, not the token or the request.
        const admin = await prisma.user.findUnique({
            where: { id: authResult.user.userId, role: { in: ['ADMIN', 'SUPER_ADMIN'] }, status: 'APPROVED' },
            select: { library: true },
        });
        if (!admin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 });

        const body = await request.json().catch(() => null);
        // The form names the library it loaded, so a mix-up is refused, not saved elsewhere.
        if (body?.library !== admin.library) {
            return NextResponse.json({ error: 'You can only change your own library’s resources.' }, { status: 403 });
        }
        const resources = parseLibraryResources(body);
        if ('error' in resources) return NextResponse.json(resources, { status: 400 });

        const library = await prisma.library.findUnique({ where: { name: admin.library }, select: { id: true } });
        if (!library) return NextResponse.json({ error: 'Library not found' }, { status: 404 });

        const data = { notice: resources.notice, links: resources.links.map((link) => ({ ...link })) };
        await prisma.libraryResources.upsert({
            where: { libraryId: library.id },
            create: { libraryId: library.id, ...data },
            update: data,
        });
        return NextResponse.json({ library: admin.library, ...resources });
    } catch (error) {
        console.error('Save resources error:', error);
        return NextResponse.json({ error: 'Failed to save resources' }, { status: 500 });
    }
}
