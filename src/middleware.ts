import { NextRequest, NextResponse } from 'next/server';
import { libraryNameToUrlSlug } from '@/lib/library';
import {
    KIOSK_ACCESS_COOKIE,
    KIOSK_ACCESS_MAX_AGE_SEC,
    createKioskAccessCookieValue,
    isValidKioskAccessCookie,
    libraryTokens,
    timingSafeEqualString,
} from '@/lib/kioskAccess';

export async function middleware(request: NextRequest) {
    const token = process.env.KIOSK_ACCESS_TOKEN || '';
    const { pathname, searchParams } = request.nextUrl;

    if (request.method === 'GET' && pathname === '/api/health') {
        return NextResponse.next();
    }

    // Cron routes have their own CRON_SECRET authorization and must be
    // reachable by Vercel without a kiosk browser cookie.
    if (pathname.startsWith('/api/cron/')) {
        return NextResponse.next();
    }

    const tokens = libraryTokens();
    if (!token && !tokens.size) {
        if (process.env.NODE_ENV === 'production' || process.env.VERCEL) {
            return new NextResponse('Kiosk access is not configured', { status: 503 });
        }
        return NextResponse.next();
    }
    if (!process.env.JWT_SECRET) return new NextResponse('Kiosk access is not configured', { status: 503 });

    const param = searchParams.get('access');
    const segment = /^\/l\/([^/]+)\/?$/.exec(pathname)?.[1];
    let slug: string | undefined;
    if (segment) {
        try {
            slug = libraryNameToUrlSlug(decodeURIComponent(segment));
        } catch {
            return new NextResponse('Invalid library', { status: 400 });
        }
    }
    const scopedToken = slug && tokens.get(slug);
    if (param && ((token && timingSafeEqualString(param, token)) ||
        (scopedToken && timingSafeEqualString(param, scopedToken)))) {
        const cleanUrl = new URL(pathname, request.url);
        const response = NextResponse.redirect(cleanUrl);
        response.cookies.set(KIOSK_ACCESS_COOKIE, await createKioskAccessCookieValue(token, new Date(), slug), {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production' || request.nextUrl.protocol === 'https:',
            sameSite: 'lax',
            maxAge: KIOSK_ACCESS_MAX_AGE_SEC,
            path: '/',
        });
        return response;
    }

    // If a validly signed, unexpired cookie is present, allow through
    const cookie = request.cookies.get(KIOSK_ACCESS_COOKIE);
    if (await isValidKioskAccessCookie(cookie?.value, token)) {
        return NextResponse.next();
    }

    // No valid cookie, no token — blocked
    return new NextResponse(
        `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Access Restricted</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; font-family: sans-serif; background: #f5f5f5; color: #111; }
    .box { text-align: center; padding: 60px 40px; }
    h1 { font-size: 1.5rem; font-weight: bold; margin-bottom: 12px; }
    p { font-size: 0.95rem; color: #666; }
  </style>
</head>
<body>
  <div class="box">
    <h1>Access Restricted</h1>
    <p>This service is only available on authorized library kiosk devices.</p>
  </div>
</body>
</html>`,
        {
            status: 403,
            headers: { 'Content-Type': 'text/html' },
        }
    );
}

export const config = {
    matcher: [
        /*
         * Match all paths except:
         * - _next/static (static files)
         * - _next/image (image optimization)
         * - favicon, fonts, images, and other public assets
         */
        '/((?!_next/static|_next/image|favicon.ico|fonts|images|file.svg|globe.svg|next.svg|vercel.svg|window.svg).*)',
    ],
};
