import {withRequestLanguage} from '@/i18n/generation';
import { getCurrentIdentityServer } from '@/features/auth/current-identity-server';
import { getGuestClaimServer, getGuestSessionServer } from '@/features/auth/guest-server';
import { createGuestHoldHandler } from '@/features/auth/guest-hold-api';
import { guestMergeTestEnabled } from '@/features/auth/guest-isolation';
import { isFeatureEnabled } from '@/lib/feature-flags';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
function handle(request: Request) {
  const enabled = guestMergeTestEnabled(request, process.env.APP_URL,
    process.env.GUEST_MERGE_PREVIEW === '1' && isFeatureEnabled('guest_claim'));
  return createGuestHoldHandler({
    enabled,
    readUser: async incoming => {
      const identity = await getCurrentIdentityServer().resolveExisting(incoming);
      return identity?.kind === 'user' ? { id: identity.userId, learnerId: identity.learnerId } : null;
    },
    proof: cookie => getGuestSessionServer().getClaimProof(cookie),
    hold: (userId, proof) => getGuestClaimServer().hold({ learnerId: proof.learnerId, userId }, proof),
    // The SQL function uses only the authenticated user ID; this context does not grant guest access.
    pending: userId => getGuestClaimServer().pending({ learnerId: userId, userId }),
  })(request);
}

export const GET = withRequestLanguage(handle);
export const POST = withRequestLanguage(handle);
