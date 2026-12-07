import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {createQuestionReviewModule} from '@/features/questions/question-review-module';
import {createQuestionReviewHandler} from '@/features/questions/question-review-api';
import {isFeatureEnabled} from '@/lib/feature-flags';

export const runtime='nodejs';
export const dynamic='force-dynamic';
 async function getInLanguage(request:Request,context:{params:Promise<{id:string}>}) {
  const enabled=isFeatureEnabled('grounded_generation');
  return createQuestionReviewHandler({enabled,...(enabled?{identity:getCurrentIdentityServer(),
    reviews:createQuestionReviewModule(getPostgresServerRuntime())}:{})})(request,(await context.params).id);
}

export const GET = withRequestLanguage(getInLanguage);
