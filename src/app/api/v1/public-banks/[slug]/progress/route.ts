import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {getBank,getQuestions} from '@/lib/db';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createPublicBankProgressHandler} from '@/features/quiz/public-bank-sync-api';
import {listPublicBankHistory,readPublicBankProgress,writePublicBankProgress} from '@/features/quiz/public-bank-sync-server';

export const runtime='nodejs';export const dynamic='force-dynamic';
const handle=createPublicBankProgressHandler({
 enabled:()=>isFeatureEnabled('public_bank_sync'),
 identity:request=>getCurrentIdentityServer().resolveExisting(request),bank:getBank,questions:getQuestions,
 read:(learner,bank,questions)=>readPublicBankProgress(getPostgresServerRuntime(),learner,bank,questions),
 history:(learner,bank,cursor)=>listPublicBankHistory(getPostgresServerRuntime(),learner,bank,cursor),
 write:(learner,bank,questions,input)=>writePublicBankProgress(getPostgresServerRuntime(),learner,bank,questions,input),
});
type Context={params:Promise<{slug:string}>};
async function route(request:Request,context:Context){return handle(request,(await context.params).slug);}
export const GET=withRequestLanguage(route);export const POST=withRequestLanguage(route);
