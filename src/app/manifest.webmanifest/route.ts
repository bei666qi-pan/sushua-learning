import {localizedManifest} from '@/i18n/brand';
import {getRequestPreferences} from '@/i18n/request-preferences';

export const dynamic = 'force-dynamic';

export async function GET() {
  const {preferences} = await getRequestPreferences();
  return Response.json(localizedManifest(preferences.uiLocale), {
    headers: {'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'private, no-store', vary: 'Cookie, Accept-Language'},
  });
}
