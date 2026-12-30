import { NextRequest, NextResponse } from 'next/server';
import {
    KIOSK_ACCESS_COOKIE,
    KIOSK_ACCESS_MAX_AGE_SEC,
    createKioskAccessCookieValue,
    isValidKioskAccessCookie,
    timingSafeEqualString,
} from '@/lib/kioskAccess';
import {
    HOME_ACCESS_COOKIE,
    HOME_LIBRARY_COOKIE,
    isHomeAccessEnabled,
    isHomePatronPath,
    isHomePublicFile,
    isHomePublicPath,
    isValidHomeAccessCookie,
} from '@/lib/homeAccess';

export async function middleware(request: NextRequest) {
    const token = process.env.KIOSK_ACCESS_TOKEN;
    const { pathname, searchParams } = request.nextUrl;

    // Cron routes have their own CRON_SECRET authorization and must be
    // reachable by Vercel without a kiosk browser cookie.
    if (pathname.startsWith('/api/cron/')) {
        return NextResponse.next();
    }

    // If no token is configured, allow all access (dev/preview mode)
    if (!token) {
        return NextResponse.next();
    }

    // If the secret token is in the URL, set the cookie and redirect to clean URL
    const param = searchParams.get('access');
    if (param !== null && timingSafeEqualString(param, token)) {
        const cleanUrl = new URL(pathname, request.url);
        const response = NextResponse.redirect(cleanUrl);
        response.cookies.set(KIOSK_ACCESS_COOKIE, await createKioskAccessCookieValue(token), {
            httpOnly: true,
            sameSite: 'lax',
            maxAge: KIOSK_ACCESS_MAX_AGE_SEC,
            path: '/',
        });
        return response;
    }

    // If a validly signed, unexpired cookie is present, allow through
    const cookie = request.cookies.get(KIOSK_ACCESS_COOKIE);
    if (await isValidKioskAccessCookie(cookie?.value, token)) {
        // The kiosk is a shared screen with its own sign-in. Keep the home one off it.
        if (isHomePublicPath(pathname)) {
            return pathname.startsWith('/api/')
                ? NextResponse.json({ error: 'Use the kiosk sign-in on this device.' }, { status: 403 })
                : NextResponse.redirect(new URL('/', request.url));
        }
        return NextResponse.next();
    }

    // Away from the kiosk: the home sign-in, then the patron pages for whoever passed it.
    const homeEnabled = isHomeAccessEnabled();
    if (homeEnabled) {
        if (isHomePublicPath(pathname) || isHomePublicFile(pathname)) return NextResponse.next();
        if (isHomePatronPath(pathname) && await isValidHomeAccessCookie(request.cookies.get(HOME_ACCESS_COOKIE)?.value)) {
            return NextResponse.next();
        }
        // This browser has signed in from home before, so send it back there and
        // not to a dead end. API calls still get the refusal below.
        const isPage = pathname === '/' || isHomePatronPath(pathname);
        if (isPage && !pathname.startsWith('/api/') && request.cookies.has(HOME_LIBRARY_COOKIE)) {
            return NextResponse.redirect(new URL('/signin', request.url));
        }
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
    ${homeEnabled
        ? '<p>This page opens on library kiosks.</p><p><a href="/signin">At home? Sign in with your library</a></p>'
        : '<p>This service is only available on authorized library kiosk devices.</p>'}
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
