import {withCapacityBoundary} from '@/features/capacity/server';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {createOperationalEvents} from '@/features/operations/events';
import {runtimeDiagnosticDeadline} from '@/features/operations/runtime-diagnostic';
import {createOperationalEventHandler} from '@/features/operations/api';
import {getDb} from '@/lib/db';
import {allow,clientIp} from '@/lib/ratelimit';
export const runtime='nodejs';
async function capacityPost(request:Request){return createOperationalEventHandler({origin:new URL(process.env.APP_URL??request.url).origin,allow:r=>allow('ops-client:'+clientIp(r),120,60000),identity:async r=>{const identity=await getCurrentIdentityServer().resolve(r);return {learnerId:identity.learnerId,...(identity.kind==='guest'?{setCookie:identity.setCookie}:{})};},record:event=>createOperationalEvents(getDb()).record(event),runtimeDiagnosticsEnabled:!!runtimeDiagnosticDeadline(process.env.SUSHUA_RUNTIME_DIAGNOSTICS_WINDOW)})(request);}

export const POST=withCapacityBoundary(capacityPost);
