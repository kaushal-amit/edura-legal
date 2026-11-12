// Phase 11 - B4: `/` is the signed-in Assist home. A visitor without a session cookie lands on the public
// site (/welcome) instead of being bounced to /login. A stale cookie still ends at /login through the app's 401 handling.
import { NextResponse, type NextRequest } from 'next/server';

export function middleware(req: NextRequest) {
  if (!req.cookies.has('edura_session')) {
    const url = req.nextUrl.clone();
    url.pathname = '/welcome';
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ['/'] };
