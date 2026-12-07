import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {createSiteConsentModule} from '@/features/ai/site-consent-module';
import {createSiteConsentHandlers} from '@/features/ai/site-consent-api';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {after} from 'next/server';
import {isAdminObservation} from '@/features/admin/observation';
import {recordVisitMetadata} from '@/features/engagement/server';
export const runtime='nodejs';
export const dynamic='force-dynamic';
function handlers(){
 const enabled=isFeatureEnabled('workspace_library');
 return createSiteConsentHandlers({enabled,publicOrigin:process.env.APP_URL,
  identity:enabled?getCurrentIdentityServer():undefined,
  consent:enabled?createSiteConsentModule(getPostgresServerRuntime()):undefined,
  afterRead:(identity,request)=>after(async()=>{try{if(!await isAdminObservation(request))await recordVisitMetadata(identity,request);}catch{/* Observation never affects learning. */}}),
 });
}
 function getInLanguage(request:Request){return handlers().GET(request);}
 function postInLanguage(request:Request){return handlers().POST(request);}
 function deleteInLanguage(request:Request){return handlers().DELETE(request);}

export const GET = withRequestLanguage(getInLanguage);
export const POST = withRequestLanguage(postInLanguage);
export const DELETE = withRequestLanguage(deleteInLanguage);
