import {NextResponse, type NextRequest} from 'next/server';
import {getDb} from '@/lib/db';
import {listDiscoveryBanks} from '@/features/discovery/catalog';
import {checkDiscoveryRequest, discoveryNotFound} from '@/features/discovery/request';

function unavailable() { return new NextResponse(null, {status: 503, headers: {'cache-control':'no-store','retry-after':'30'}}); }

/** The public locale is derived from the path, never from a client-supplied header. */
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers), pathname = request.nextUrl.pathname;
  headers.delete('x-sushua-discovery-locale');
  headers.delete('x-sushua-noindex');
  headers.delete('x-sushua-root-document');
  if (pathname === '/') headers.set('x-sushua-root-document', '1');
  const noindex = /^\/(?:home|explore|b|courses|classroom|account|login|upload|workspaces|learn|practice|reviews|review|flashcards|wrong-questions|question-management|question-review|source-review|card-review|feedback|try)(?:\/|$)/.test(pathname);
  if (noindex) headers.set('x-sushua-noindex', '1');
  if (pathname === '/discover' || pathname.startsWith('/discover/')) {
    const route = checkDiscoveryRequest(pathname, request.nextUrl.searchParams, getDb);
    if (route.status === 'unavailable') return unavailable();
    if (route.status === 'not-found') {
      return new NextResponse(discoveryNotFound(route.locale, route.bank), {status: 404, headers: {'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-robots-tag':'noindex'}});
    }
    headers.set('x-sushua-discovery-locale', route.locale);
  }
  if (pathname === '/sitemap.xml') {
    try { listDiscoveryBanks(getDb()); } catch { return unavailable(); }
  }
  const response = NextResponse.next({request: {headers}});
  if (/^\/discover\/[^/]+\/banks(?:\/|$)/.test(pathname)) response.headers.set('Cache-Control', 'no-store');
  if (noindex) response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return response;
}

export const config = {matcher: ['/((?!_next/static|_next/image|favicon.ico).*)']};
