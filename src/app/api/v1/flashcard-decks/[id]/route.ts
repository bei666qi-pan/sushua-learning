import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createFlashcardDeckManageHandler} from '@/features/flashcards/deck-manage-api';
import {createFlashcardDeckManager} from '@/features/flashcards/deck-manage-module';
export const runtime='nodejs';
export const dynamic='force-dynamic';
function base(){return {enabled:isFeatureEnabled('flashcards_v1'),publicOrigin:process.env.APP_URL??process.env.BETTER_AUTH_URL};}
async function handle(request:Request,params:Promise<{id:string}>){
  const {id}=await params;const deps=base();
  if(!deps.enabled)return createFlashcardDeckManageHandler(deps)(request,id);
  try{return createFlashcardDeckManageHandler({...deps,identity:getCurrentIdentityServer(),decks:createFlashcardDeckManager(getPostgresServerRuntime())})(request,id);}
  catch{return createFlashcardDeckManageHandler(deps)(request,id);}
}
 function getInLanguage(request:Request,{params}:{params:Promise<{id:string}>}){return handle(request,params);}
 function patchInLanguage(request:Request,{params}:{params:Promise<{id:string}>}){return handle(request,params);}
 function deleteInLanguage(request:Request,{params}:{params:Promise<{id:string}>}){return handle(request,params);}

export const GET = withRequestLanguage(getInLanguage);
export const PATCH = withRequestLanguage(patchInLanguage);
export const DELETE = withRequestLanguage(deleteInLanguage);
