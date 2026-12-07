import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createFlashcardBatchHandler} from '@/features/flashcards/card-manage-api';
import {createFlashcardManager} from '@/features/flashcards/card-manage-module';
export const runtime='nodejs';
export const dynamic='force-dynamic';
 function postInLanguage(request:Request){
  const base={enabled:isFeatureEnabled('flashcards_v1'),publicOrigin:process.env.APP_URL??process.env.BETTER_AUTH_URL};
  if(!base.enabled)return createFlashcardBatchHandler(base)(request);
  try{return createFlashcardBatchHandler({...base,identity:getCurrentIdentityServer(),cards:createFlashcardManager(getPostgresServerRuntime())})(request);}
  catch{return createFlashcardBatchHandler(base)(request);}
}

export const POST = withRequestLanguage(postInLanguage);
