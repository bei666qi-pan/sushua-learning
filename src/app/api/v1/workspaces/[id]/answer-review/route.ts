import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {getJobDispatcherServer} from '@/features/jobs/dispatcher-server';
import {createAnswerQualityRequestModule} from '@/features/questions/answer-quality-request-module';
import {createAnswerQualityHandlers} from '@/features/questions/answer-quality-api';
import {isFeatureEnabled} from '@/lib/feature-flags';

export const runtime='nodejs';
export const dynamic='force-dynamic';
function handlers(){
 const enabled=isFeatureEnabled('grounded_generation');
 return createAnswerQualityHandlers({enabled,publicOrigin:process.env.APP_URL??process.env.BETTER_AUTH_URL,...(enabled?{
  identity:getCurrentIdentityServer(),requests:createAnswerQualityRequestModule(getPostgresServerRuntime()),dispatcher:getJobDispatcherServer(),
 }:{})});
}
 async function getInLanguage(request:Request,context:{params:Promise<{id:string}>}){
 return handlers().GET(request,(await context.params).id);
}
 async function postInLanguage(request:Request,context:{params:Promise<{id:string}>}){
 return handlers().POST(request,(await context.params).id);
}

export const GET = withRequestLanguage(getInLanguage);
export const POST = withRequestLanguage(postInLanguage);
