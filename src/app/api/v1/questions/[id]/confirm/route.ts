import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {createQuestionConfirmationModule} from '@/features/questions/question-confirmation-module';
import {createQuestionConfirmationHandler} from '@/features/questions/question-confirmation-api';
import {isFeatureEnabled} from '@/lib/feature-flags';

export const runtime='nodejs';
export const dynamic='force-dynamic';
 async function postInLanguage(request:Request,context:{params:Promise<{id:string}>}) {
  const enabled=isFeatureEnabled('grounded_generation');
  return createQuestionConfirmationHandler({enabled,publicOrigin:process.env.APP_URL??process.env.BETTER_AUTH_URL,...(enabled?{
    identity:getCurrentIdentityServer(),confirmations:createQuestionConfirmationModule(getPostgresServerRuntime()),
  }:{})})(request,(await context.params).id);
}

export const POST = withRequestLanguage(postInLanguage);
