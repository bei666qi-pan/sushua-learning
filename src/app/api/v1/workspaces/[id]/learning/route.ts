import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {createLearningPreparation} from '@/features/learning/preparation';
import {createLearningHandler} from '@/features/learning/api';
import {getJobDispatcherServer} from '@/features/jobs/dispatcher-server';
import {isFeatureEnabled} from '@/lib/feature-flags';
export const runtime='nodejs';export const dynamic='force-dynamic';
async function handle(request:Request,context:{params:Promise<{id:string}>}){
 const enabled=isFeatureEnabled('grounded_generation');
 const preparations=enabled?createLearningPreparation(getPostgresServerRuntime()):undefined;
 return createLearningHandler({enabled,publicOrigin:process.env.APP_URL??process.env.BETTER_AUTH_URL,...(enabled&&preparations?{identity:getCurrentIdentityServer(),preparations,dispatcher:getJobDispatcherServer()}:{})})(request,(await context.params).id);
}
const localized=withRequestLanguage(handle);
export {localized as GET,localized as POST};
