import {readAccessRegion} from './access-region';
import {parseVisitSourceHeader} from './visit-source';
import {isAdminObservation} from '@/features/admin/observation';
import {getCurrentIdentityServer} from '../auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createEngagementHandler} from './api';
import type {CurrentIdentity} from '../auth/current-identity';
import type {PostgresRuntime} from '@/db/postgres/runtime';
/** Coarse metadata is independent of foreground timing and never creates an identity. */
export async function recordVisitMetadata(identity:CurrentIdentity,request:Request,runtime:PostgresRuntime=getPostgresServerRuntime()){
 const observed=await readAccessRegion(request);
 const source=parseVisitSourceHeader(request.headers.get('x-sushua-visit-source'));
 if(!observed.countryCode&&!observed.uiLocale&&!source)return false;
 await runtime.withTenant(identity,async({query})=>{
  if(observed.countryCode||observed.uiLocale)await query('SELECT record_access_region_v1($1,$2)',[observed.countryCode,observed.uiLocale]);
  if(source)await query('SELECT record_visit_source_v1($1,$2,$3)',[source.visitId,source.channel,source.method]);
 },{purpose:'observation'});
 return Boolean(source);
}
export function engagementHandler(kind:'activity'|'bank-activity'|'feedback'){
 const enabled=isFeatureEnabled('workspace_library');
 return createEngagementHandler({kind,enabled,origin:process.env.APP_URL,
  exclude:isAdminObservation,
  identity:enabled?getCurrentIdentityServer():undefined,
  save:enabled?async(identity,body,request)=>{
   let sourceRecorded=false;
   if(kind==='activity')try{sourceRecorded=await recordVisitMetadata(identity,request);}catch{/* Enrichment never interrupts the existing heartbeat. */}
   return getPostgresServerRuntime().withTenant(identity,async({query})=>{
   if(kind==='bank-activity'){
    if(!body||!('sessionId' in body))throw new Error('invalid_bank_observation');
    await query('SELECT record_public_bank_observation_v1($1,$2)',[body.sessionId,body.answers]);
    return {accepted:true};
   }
   if(kind==='activity'){
    if(body&&'tabId' in body)await query('SELECT record_activity_v3($1,$2,$3,$4,$5)',[body.tabId,body.path,body.visible,body.active,body.sequence]);
    else await query('SELECT record_activity_v1()');
    return {accepted:true,...(sourceRecorded?{sourceRecorded:true}:{})};
   }
   if(!body||!('message' in body))throw new Error('feedback_invalid');
   const result=await query<{id:string}>('SELECT submit_feedback_v1($1,$2,$3,$4) AS id',[body.id,body.category,body.message,body.contact]);
   return {id:result.rows[0].id};
  },kind!=='feedback'?{purpose:'observation'}:undefined);}:undefined,
 });
}
