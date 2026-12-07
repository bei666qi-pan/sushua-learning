import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {getJobDispatcherServer} from '@/features/jobs/dispatcher-server';
import {createFlashcardGenerationRequestModule} from '@/features/flashcards/generation-request-module';
import {createFlashcardGenerationHandler} from '@/features/flashcards/generation-api';
import {isFeatureEnabled} from '@/lib/feature-flags';

export const runtime='nodejs';
export const dynamic='force-dynamic';
 async function postInLanguage(request:Request,context:{params:Promise<{id:string}>}){
 const enabled=isFeatureEnabled('flashcards_v1')&&isFeatureEnabled('grounded_generation');
 return createFlashcardGenerationHandler({enabled,publicOrigin:process.env.APP_URL??process.env.BETTER_AUTH_URL,...(enabled?{
  identity:getCurrentIdentityServer(),requests:createFlashcardGenerationRequestModule(getPostgresServerRuntime()),dispatcher:getJobDispatcherServer(),
 }:{})})(request,(await context.params).id);
}

export const POST = withRequestLanguage(postInLanguage);
