import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createFlashcardImportHandler} from '@/features/flashcards/card-manage-api';
import {createFlashcardManager} from '@/features/flashcards/card-manage-module';
export const runtime='nodejs';
export const dynamic='force-dynamic';
 async function postInLanguage(request:Request,{params}:{params:Promise<{id:string}>}){
  const base={enabled:isFeatureEnabled('flashcards_v1'),publicOrigin:process.env.APP_URL??process.env.BETTER_AUTH_URL};
  const {id}=await params;
  if(!base.enabled)return createFlashcardImportHandler(base)(request,id);
  try{return createFlashcardImportHandler({...base,identity:getCurrentIdentityServer(),cards:createFlashcardManager(getPostgresServerRuntime())})(request,id);}
  catch{return createFlashcardImportHandler(base)(request,id);}
}

export const POST = withRequestLanguage(postInLanguage);
