import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createFlashcardDeckHandler} from '@/features/flashcards/deck-create-api';
import {createFlashcardDeckModule} from '@/features/flashcards/deck-create-module';
import {createFlashcardDeckListHandler} from '@/features/flashcards/deck-list-api';
import {createFlashcardDeckReader} from '@/features/flashcards/deck-read-module';
export const runtime='nodejs';
export const dynamic='force-dynamic';
 function getInLanguage(request:Request){
  const enabled=isFeatureEnabled('flashcards_v1');
  try{return createFlashcardDeckListHandler({enabled,...(enabled?{identity:getCurrentIdentityServer(),decks:createFlashcardDeckReader(getPostgresServerRuntime())}:{})})(request);}
  catch{return createFlashcardDeckListHandler({enabled})(request);}
}
 function postInLanguage(request:Request){
  const base={enabled:isFeatureEnabled('flashcards_v1'),publicOrigin:process.env.APP_URL??process.env.BETTER_AUTH_URL};
  try{return createFlashcardDeckHandler({...base,...(base.enabled?{identity:getCurrentIdentityServer(),decks:createFlashcardDeckModule(getPostgresServerRuntime())}:{})})(request);}
  catch{return createFlashcardDeckHandler(base)(request);}
}

export const GET = withRequestLanguage(getInLanguage);
export const POST = withRequestLanguage(postInLanguage);
