import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createFlashcardDeckExportHandler} from '@/features/flashcards/deck-export-api';
import {createFlashcardListReader} from '@/features/flashcards/card-list-module';
export const runtime='nodejs';
export const dynamic='force-dynamic';
 async function getInLanguage(request:Request,{params}:{params:Promise<{id:string}>}){
  const enabled=isFeatureEnabled('flashcards_v1');
  const {id}=await params;
  try{return createFlashcardDeckExportHandler({enabled,...(enabled?{identity:getCurrentIdentityServer(),cards:createFlashcardListReader(getPostgresServerRuntime())}:{})})(request,id);}
  catch{return createFlashcardDeckExportHandler({enabled})(request,id);}
}

export const GET = withRequestLanguage(getInLanguage);
