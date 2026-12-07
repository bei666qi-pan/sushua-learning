import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
export function createSourceRetention(runtime:PostgresRuntime,storage:{removeTemporarySources(key:string):Promise<void>}){
 return {async tick(){
  const token=uuidv7(),actor={learnerId:token};
  const {rows}=await runtime.withTenant(actor,tx=>tx.query<{id:string;object_key:string}>('SELECT id,object_key FROM claim_expired_originals_v1($1)',[token]));
  let failed=false;
  for(const row of rows){try{
   await storage.removeTemporarySources(row.object_key);
   const result=await runtime.withTenant(actor,tx=>tx.query<{finished:boolean}>('SELECT finish_original_retention_v1($1,$2) AS finished',[row.id,token]));
   if(!result.rows[0]?.finished)throw Error('source_retention_lease_lost');
  }catch{failed=true;}}
  if(failed)throw Error('source_retention_retry_pending');
 }};
}
