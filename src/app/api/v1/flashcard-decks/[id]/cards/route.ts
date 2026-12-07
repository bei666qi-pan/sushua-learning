import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createManualFlashcardHandler} from '@/features/flashcards/card-create-api';
import {createManualFlashcardModule} from '@/features/flashcards/card-create-module';
export const runtime='nodejs';
export const dynamic='force-dynamic';
 async function postInLanguage(request:Request,{params}:{params:Promise<{id:string}>}){
  const base={enabled:isFeatureEnabled('flashcards_v1'),publicOrigin:process.env.APP_URL??process.env.BETTER_AUTH_URL};
  if(!base.enabled)return createManualFlashcardHandler(base)(request,'');
  const {id}=await params;
  try{return createManualFlashcardHandler({...base,identity:getCurrentIdentityServer(),cards:createManualFlashcardModule(getPostgresServerRuntime())})(request,id);}
  catch{return createManualFlashcardHandler(base)(request,id);}
}

import {createFlashcardListHandler} from '@/features/flashcards/card-list-api';
import {createFlashcardListReader} from '@/features/flashcards/card-list-module';
 async function getInLanguage(request:Request,{params}:{params:Promise<{id:string}>}){
  const {id}=await params,base={enabled:isFeatureEnabled('flashcards_v1')};
  if(!base.enabled)return createFlashcardListHandler(base)(request,id);
  try{return createFlashcardListHandler({...base,identity:getCurrentIdentityServer(),cards:createFlashcardListReader(getPostgresServerRuntime())})(request,id);}
  catch{return createFlashcardListHandler(base)(request,id);}
}

export const POST = withRequestLanguage(postInLanguage);
export const GET = withRequestLanguage(getInLanguage);
