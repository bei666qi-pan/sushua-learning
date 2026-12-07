import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getJobDispatcherServer} from '@/features/jobs/dispatcher-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {createVariantRequestModule} from '@/features/questions/variant-request-module';
import {createVariantHandler} from '@/features/questions/variant-api';
import {isFeatureEnabled} from '@/lib/feature-flags';

export const runtime='nodejs';
export const dynamic='force-dynamic';

 async function postInLanguage(request:Request,context:{params:Promise<{id:string}>}) {
  const enabled=isFeatureEnabled('variants_v1');
  return createVariantHandler({enabled,publicOrigin:process.env.APP_URL??process.env.BETTER_AUTH_URL,...(enabled?{
    identity:getCurrentIdentityServer(),requests:createVariantRequestModule(getPostgresServerRuntime()),dispatcher:getJobDispatcherServer(),
  }:{})})(request,(await context.params).id);
}

export const POST = withRequestLanguage(postInLanguage);
