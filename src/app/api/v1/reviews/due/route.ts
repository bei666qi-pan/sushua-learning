import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createReviewDueModule} from '@/features/flashcards/review-due-module';
import {createReviewDueHandler} from '@/features/flashcards/review-due-api';

export const runtime='nodejs';
export const dynamic='force-dynamic';
 function getInLanguage(request:Request){
  const enabled=isFeatureEnabled('flashcards_v1')&&isFeatureEnabled('fsrs_v1');
  return createReviewDueHandler({enabled,...(enabled?{identity:getCurrentIdentityServer(),reviews:createReviewDueModule(getPostgresServerRuntime())}:{})})(request);
}

export const GET = withRequestLanguage(getInLanguage);
