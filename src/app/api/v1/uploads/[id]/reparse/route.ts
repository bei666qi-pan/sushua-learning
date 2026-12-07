import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {createReparseHandler} from '@/features/uploads/reparse-api';
import {reparseUploadedDocument} from '@/features/uploads/reparse-server';
import {isFeatureEnabled} from '@/lib/feature-flags';
export const runtime='nodejs';
export const dynamic='force-dynamic';
 async function postInLanguage(request:Request,context:{params:Promise<{id:string}>}){
 const enabled=isFeatureEnabled('async_ingestion');
 return createReparseHandler({enabled,identity:enabled?getCurrentIdentityServer():undefined,reparse:enabled?reparseUploadedDocument:undefined})(request,(await context.params).id);
}

export const POST = withRequestLanguage(postInLanguage);
