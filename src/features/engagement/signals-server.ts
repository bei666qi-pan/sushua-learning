import {getCurrentIdentityServer} from '../auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createSignalsHandler,type AiSignalInput} from './signals';
export function signalsHandler(){
 const enabled=isFeatureEnabled('workspace_library');
 return createSignalsHandler({enabled,origin:process.env.APP_URL,
  identity:enabled?getCurrentIdentityServer():undefined,
  save:enabled?async(identity,body:AiSignalInput)=>getPostgresServerRuntime().withTenant(identity,async({query})=>{
   if(body.kind==='rating'){
    const result=await query<{id:string}>('SELECT submit_ai_rating_v1($1,$2,$3,$4) AS id',[body.id,body.surface,body.targetKey,body.value]);
    return {id:result.rows[0].id,kind:'rating'};
   }
   const result=await query<{data:{id:string;status:string;already:boolean}}>('SELECT submit_ai_pulse_v1($1,$2,$3) AS data',[body.id,body.value,body.note??'']);
   return result.rows[0].data;
  }):undefined,
 });
}
