import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createReviewHandler} from '@/features/flashcards/review-api';
import {createReviewSubmitModule} from '@/features/flashcards/review-submit-module';

export const runtime='nodejs';
export const dynamic='force-dynamic';
 function postInLanguage(request:Request){
  const enabled=isFeatureEnabled('flashcards_v1')&&isFeatureEnabled('fsrs_v1');
  return createReviewHandler({enabled,publicOrigin:process.env.APP_URL??process.env.BETTER_AUTH_URL,
    ...(enabled?{identity:getCurrentIdentityServer(),reviews:createReviewSubmitModule(getPostgresServerRuntime())}:{})})(request);
}

export const POST = withRequestLanguage(postInLanguage);
