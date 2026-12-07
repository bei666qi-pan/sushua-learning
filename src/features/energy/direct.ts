import {reserveTextOutput,type WorkUsage} from './usage-server';
import {visibleCharacters,resultText} from './usage-v2';
import {createHash} from 'node:crypto';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import type {CurrentIdentity} from '@/features/auth/current-identity';
import type {EnergyKind} from './model';

/** Legacy synchronous surfaces use the same account ledger; cached/rule-only results stay free. */
export function directEnergy(request:Request,namespace:string,kind:EnergyKind,quantity:number,fingerprint:string,identity?:CurrentIdentity,texts:readonly string[]=[]){
 let actor=identity,id:string|undefined,cached:string|undefined,callIndex=0,usage:WorkUsage|undefined;
 const hash=createHash('sha256').update(fingerprint).digest('hex');
 const key=`direct:${namespace}:${request.headers.get('idempotency-key')??hash}`;
 const results:Array<string|null>=[];
 const runtime=()=>getPostgresServerRuntime();
 const begin=async()=>{
  if(id)return cached;actor??=await getCurrentIdentityServer().resolve(request);
  const value=await runtime().withTenant(actor,async tx=>(await tx.query<{data:{id:string;result?:string;usage?:boolean}}> ('SELECT energy_direct_begin_v2($1,$2,$3,$4) AS data',[key,hash,kind,Math.max(1,quantity)])).rows[0].data);
  id=value.id;cached=value.result;if(value.usage)usage={requestId:id,runtime:runtime(),actor};return cached;
 };
 return {
  begin,
  async run(operation:()=>Promise<string|null>){
   const index=callIndex++,saved=await begin();
   if(saved!==undefined){try{const rows=JSON.parse(saved);if(Array.isArray(rows))return rows[index]??null;}catch{}return saved;}
   await runtime().withTenant(actor!,tx=>tx.query('SELECT assert_learner_access_v1($1)',[actor!.learnerId]));
   if(usage){const prior=await runtime().withTenant(actor!,async tx=>(await tx.query<{data:{received:boolean;result:string|null}}>('SELECT energy_direct_step_v2($1,$2,NULL,false) AS data',[id,index])).rows[0].data);if(prior.received){results[index]=prior.result;return prior.result;}}
   const result=await operation();
   if(usage)await runtime().withTenant(actor!,tx=>tx.query('SELECT energy_direct_step_v2($1,$2,$3,true)',[id,index,result]));
   results[index]=result;return result;
  },
  async prepare(desiredChars=16000){await begin();return cached===undefined&&usage?reserveTextOutput(usage,texts,desiredChars):undefined;},
  async dispatch(){await begin();if(usage)await runtime().withTenant(actor!,tx=>tx.query('SELECT energy_direct_step_v2($1,0,NULL,false)',[id]));},
  async assert(){actor??=await getCurrentIdentityServer().resolve(request);await runtime().withTenant(actor,tx=>tx.query('SELECT assert_learner_access_v1($1)',[actor!.learnerId]));},
  async finish(success:boolean,output=JSON.stringify(results),visible=(()=>{try{return resultText(JSON.parse(output));}catch{return output;}})()){if(id&&actor&&cached===undefined)await runtime().withTenant(actor,async tx=>{if(usage){await tx.query('SELECT energy_direct_finish_v2($1,$2,$3,$4,$5)',[id,output??'',success,texts.reduce((n,t)=>n+visibleCharacters(t),0),visibleCharacters(visible??'')]);}else await tx.query('SELECT energy_direct_finish_v1($1,$2,$3)',[id,output??'',success]);});},
  get cookie(){return actor?.kind==='guest'?actor.setCookie:undefined;},
 };
}
