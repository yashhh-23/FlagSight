import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export function middleware(_request: NextRequest) {
  const response = NextResponse.next();
  const defaultWebOrigin =
    process.env.PUBLIC_WEB_ORIGIN || `http://localhost:${process.env.FLAGGUARD_WEB_PORT || 3000}`;
  const extraAncestors = (
    process.env.ALLOWED_FRAME_ANCESTORS ||
    `http://localhost:${process.env.FLAGSMITH_PORT || 8000} http://flagguard-web:${process.env.FLAGGUARD_WEB_PORT || 3000} http://localhost:${process.env.DEMO_APP_PORT || 3001}`
  )
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const frameAncestorsValue = Array.from(new Set(["'self'", defaultWebOrigin, ...extraAncestors])).join(' ');

  response.headers.set('Content-Security-Policy', `frame-ancestors ${frameAncestorsValue}`);
  return response;
}

export const config = {
  matcher: '/:path*',
};
