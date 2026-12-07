import {verifyAdminConsoleSession} from './server';
/** Internal browsing is excluded only after the admin capability is verified. */
export async function isAdminObservation(request:Request){
 const values=(request.headers.get('cookie')??'').split(';').map(v=>v.trim()).filter(v=>v.startsWith('__Host-sushua-admin='));
 if(values.length!==1)return false;
 const token=values[0].slice('__Host-sushua-admin='.length);
 return /^[a-f0-9]{64}$/.test(token)&&await verifyAdminConsoleSession(token);
}

/** No learner is created while deciding whether to omit a traffic event. */
export async function isInternalObservation(request:Request){
 if(await isAdminObservation(request))return true;
 if(!request.headers.get('cookie'))return false;
 const {getCurrentIdentityServer}=await import('@/features/auth/current-identity-server');
 const identity=await getCurrentIdentityServer().resolveExisting(request);if(!identity)return false;
 const {getPostgresServerRuntime}=await import('@/db/postgres/server');
 return getPostgresServerRuntime().withTenant(identity,async tx=>(await tx.query<{excluded:boolean}>('SELECT learner_is_internal_observation_v1() AS excluded')).rows[0].excluded,{purpose:'observation'});
}
