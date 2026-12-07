import {withRequestLanguage} from '@/i18n/generation';
import { getCurrentIdentityServer } from '@/features/auth/current-identity-server';
import { createQuestionVersionHandler } from '@/features/questions/question-version-api';
import { getQuestionReadServer } from '@/features/questions/question-read-server';
import { isFeatureEnabled } from '@/lib/feature-flags';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

 async function getInLanguage(request: Request, context: { params: Promise<{ id: string }> }) {
  const enabled = isFeatureEnabled('grounded_generation');
  return createQuestionVersionHandler({ enabled, ...(enabled ? {
    identity: getCurrentIdentityServer(),
    read: (actor, questionVersionId) => getQuestionReadServer().getQuestionVersion(actor, { questionVersionId }),
  } : {}) })(request, (await context.params).id);
}

export const GET = withRequestLanguage(getInLanguage);
