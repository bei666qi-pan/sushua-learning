import {withRequestLanguage} from '@/i18n/generation';
import { getCurrentIdentityServer } from '@/features/auth/current-identity-server';
import { createLearnerErrorHandler } from '@/features/wrong-questions/learner-error-api';
import { getLearnerErrorServer } from '@/features/wrong-questions/wrong-question-server';
import { isFeatureEnabled } from '@/lib/feature-flags';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

 function postInLanguage(request: Request) {
  const enabled = isFeatureEnabled('wrong_questions_v2');
  return createLearnerErrorHandler({ enabled,
    ...(enabled ? { identity: getCurrentIdentityServer(), writer: getLearnerErrorServer() } : {}),
  })(request);
}

export const POST = withRequestLanguage(postInLanguage);
