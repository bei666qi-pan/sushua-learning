import {indexNowKey} from '@/features/discovery/indexnow';

export const dynamic = 'force-dynamic';
export function GET() {
  try {
    const key = indexNowKey();
    return key ? new Response(key, {headers: {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store'}}) : new Response(null, {status: 404});
  } catch { return new Response(null, {status: 503, headers: {'cache-control': 'no-store'}}); }
}
