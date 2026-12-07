import {withRequestLanguage} from '@/i18n/generation';
import { getPostgresServerRuntime } from '@/db/postgres/server';
import { getAuthServer } from '@/features/auth/server';
import { getGuestSessionServer } from '@/features/auth/guest-server';
import { createGuestPreviewHandler } from '@/features/auth/guest-preview-api';
import { createGuestPreviewService } from '@/features/auth/guest-preview';
import { guestMergeTestEnabled } from '@/features/auth/guest-isolation';
import { isFeatureEnabled } from '@/lib/feature-flags';
import { getAuthEnergyPool } from '@/features/energy/auth-effects';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

 function getInLanguage(request: Request) {
  const enabled = guestMergeTestEnabled(request, process.env.APP_URL,
    process.env.GUEST_MERGE_PREVIEW === '1' && isFeatureEnabled('guest_claim'));
  return createGuestPreviewHandler({
    enabled,
    readUser: async incoming => {
      const session = await getAuthServer().api.getSession({ headers: incoming.headers });
      if (!session?.user) return null;
      await getAuthEnergyPool().query('SELECT assert_user_access_v1($1)', [session.user.id]);
      return { id: session.user.id };
    },
    proof: cookie => getGuestSessionServer().getClaimProof(cookie),
    preview: proof => createGuestPreviewService(getPostgresServerRuntime()).read(proof),
  })(request);
}

export const GET = withRequestLanguage(getInLanguage);
