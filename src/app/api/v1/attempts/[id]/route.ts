import {withRequestLanguage} from '@/i18n/generation';
import { getCurrentIdentityServer } from '@/features/auth/current-identity-server';
import { createAttemptHandlers } from '@/features/quiz/attempt-api';
import { getAttemptReadServer } from '@/features/quiz/attempt-server';
import { isFeatureEnabled } from '@/lib/feature-flags';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
 async function getInLanguage(request: Request, context: { params: Promise<{ id: string }> }) {
  const enabled = isFeatureEnabled('server_attempts');
  return createAttemptHandlers({ enabled,
    ...(enabled ? { identity: getCurrentIdentityServer(), reader: getAttemptReadServer() } : {}),
  }).read(request, (await context.params).id);
}

export const GET = withRequestLanguage(getInLanguage);
