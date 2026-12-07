import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {createFlashcardVersionReader} from '@/features/flashcards/card-version-reader';
import {createFlashcardVersionHandler} from '@/features/flashcards/card-version-api';
import {isFeatureEnabled} from '@/lib/feature-flags';

export const runtime='nodejs';
export const dynamic='force-dynamic';
 async function getInLanguage(request:Request,context:{params:Promise<{id:string}>}){
 const enabled=isFeatureEnabled('flashcards_v1');
 return createFlashcardVersionHandler({enabled,...(enabled?{identity:getCurrentIdentityServer(),reader:createFlashcardVersionReader(getPostgresServerRuntime())}:{})})(request,(await context.params).id);
}

export const GET = withRequestLanguage(getInLanguage);
