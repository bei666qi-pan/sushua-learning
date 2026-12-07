import {createHash} from 'node:crypto';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import type {Bank,Question} from '@/lib/types';
import {validId} from '@/features/continuity/model';
import {parseSharedBankProgress,type SharedBankProgress} from './public-bank-sync-model';
import {publicBankSourceRevision} from './public-bank-sync-source';

type Entry={bankId:number;sourceRevision:string;snapshot:SharedBankProgress;revision:number;mutationId:string;updatedAt:string};
type Receipt={requestHash:string;savedRevision:number};
const projection='bank_id::float8 AS "bankId",source_revision AS "sourceRevision",snapshot,revision,mutation_id AS "mutationId",updated_at AS "updatedAt"';
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
function canonical(value:unknown,depth=0):string{
 if(depth>32||typeof value==='number'&&!Number.isFinite(value))throw Error('invalid_request');
 if(value===null||typeof value==='boolean'||typeof value==='number'||typeof value==='string')return JSON.stringify(value);
 if(Array.isArray(value))return `[${value.map(item=>canonical(item,depth+1)).join(',')}]`;
 if(!object(value))throw Error('invalid_request');
 return `{${Object.keys(value).sort().map(k=>`${JSON.stringify(k)}:${canonical(value[k],depth+1)}`).join(',')}}`;
}
function validBank(bank:Bank,slug:string){if(bank.slug!==slug||bank.visibility!=='public'||!Number.isSafeInteger(bank.id)||bank.id<=0||!slug.length||slug.length>200)throw Error('not_found');}
async function checkDeletion(tx:TenantTransaction,learnerId:string){
 const result=await tx.query('SELECT id FROM learning_data_operations WHERE learner_id=$1 AND kind=\'delete\' AND scope=\'all\' AND state IN (\'queued\',\'running\',\'failed\') LIMIT 1',[learnerId]);
 if(result.rowCount)throw Error('learning_data_deletion_pending');
}
async function clearId(tx:TenantTransaction,learnerId:string):Promise<string|null>{
 return (await tx.query<{id:string}>("SELECT id FROM learning_data_operations WHERE learner_id=$1 AND kind='delete' AND scope='all' AND state='complete' ORDER BY finished_at DESC NULLS LAST,created_at DESC,id DESC LIMIT 1",[learnerId])).rows[0]?.id??null;
}

export async function readPublicBankProgress(runtime:PostgresRuntime,learnerId:string,bank:Bank,questions:Question[]){
 validBank(bank,bank.slug);const sourceRevision=publicBankSourceRevision(bank,questions);
 return runtime.withTenant({learnerId},async tx=>{
  await tx.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))',['learning-data:'+learnerId]);
  await checkDeletion(tx,learnerId);
  const cleared=await clearId(tx,learnerId);
  const entry=(await tx.query<Entry>(`SELECT ${projection} FROM public_bank_progress WHERE learner_id=$1 AND bank_slug=$2`,[learnerId,bank.slug])).rows[0]??null;
  return {learnerId,bankId:bank.id,sourceRevision,clearId:cleared,entry,sourceChanged:!!entry&&(entry.bankId!==bank.id||entry.sourceRevision!==sourceRevision)};
 });
}

export async function writePublicBankProgress(runtime:PostgresRuntime,learnerId:string,bank:Bank,questions:Question[],input:unknown){
 validBank(bank,bank.slug);
 if(!object(input)||Object.keys(input).some(k=>!['bankId','sourceRevision','revision','mutationId','snapshot','replaceSource','clearId'].includes(k))||!('clearId' in input)||input.clearId!==null&&!validId(input.clearId)||!Number.isSafeInteger(input.bankId)||Number(input.bankId)<=0||typeof input.sourceRevision!=='string'||!/^[0-9a-f]{64}$/.test(input.sourceRevision)||!Number.isSafeInteger(input.revision)||Number(input.revision)<0||Number(input.revision)>=2147483647||!validId(input.mutationId)||input.replaceSource!==undefined&&typeof input.replaceSource!=='boolean'||!object(input.snapshot))throw Error('invalid_request');
 const mutationId=input.mutationId,revision=Number(input.revision),requestHash=createHash('sha256').update(canonical({bankId:input.bankId,sourceRevision:input.sourceRevision,revision,snapshot:input.snapshot,replaceSource:input.replaceSource===true,clearId:input.clearId})).digest('hex');
 const currentSource=publicBankSourceRevision(bank,questions);
 return runtime.withTenant({learnerId},async tx=>{
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['learning-data:'+learnerId]);
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[learnerId+':public-bank:'+bank.slug]);
  await checkDeletion(tx,learnerId);
  const cleared=await clearId(tx,learnerId);if(input.clearId!==cleared)throw Error('data_cleared');
  const receipt=(await tx.query<Receipt>('SELECT request_hash AS "requestHash",saved_revision AS "savedRevision" FROM public_bank_progress_receipts WHERE learner_id=$1 AND bank_slug=$2 AND mutation_id=$3',[learnerId,bank.slug,mutationId])).rows[0];
  const prior=(await tx.query<Entry>(`SELECT ${projection} FROM public_bank_progress WHERE learner_id=$1 AND bank_slug=$2`,[learnerId,bank.slug])).rows[0]??null;
  if(receipt){if(receipt.requestHash!==requestHash)throw Error('idempotency_conflict');return {learnerId,status:'confirmed' as const,savedRevision:receipt.savedRevision,entry:prior,sourceRevision:currentSource,clearId:cleared};}
  if(Number(input.bankId)!==bank.id||input.sourceRevision!==currentSource)throw Error('source_changed');
  if(prior&&(prior.bankId!==bank.id||prior.sourceRevision!==currentSource)&&input.replaceSource!==true)return {learnerId,status:'source_changed' as const,entry:prior,sourceRevision:currentSource,clearId:cleared};
  if((prior?.revision??0)!==revision)return {learnerId,status:'conflict' as const,entry:prior,sourceRevision:currentSource,clearId:cleared};
  const snapshot=parseSharedBankProgress(input.snapshot,questions);
  const revisedAnswer=prior&&Object.keys(prior.snapshot.answers).some(id=>canonical(prior.snapshot.answers[id])!==canonical(snapshot.answers[id]??null));
  if(prior&&(prior.snapshot.roundId!==snapshot.roundId||prior.sourceRevision!==currentSource||prior.bankId!==bank.id||revisedAnswer)){
   await tx.query(`INSERT INTO public_bank_progress_history(learner_id,bank_slug,bank_id,source_revision,round_id,saved_revision,snapshot)
    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,[learnerId,bank.slug,prior.bankId,prior.sourceRevision,prior.snapshot.roundId,prior.revision,JSON.stringify(prior.snapshot)]);
  }
  const entry=(await tx.query<Entry>(`INSERT INTO public_bank_progress(learner_id,bank_slug,bank_id,source_revision,snapshot,mutation_id)
   VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(learner_id,bank_slug) DO UPDATE SET bank_id=excluded.bank_id,source_revision=excluded.source_revision,snapshot=excluded.snapshot,mutation_id=excluded.mutation_id,revision=public_bank_progress.revision+1,updated_at=now() RETURNING ${projection}`,[learnerId,bank.slug,bank.id,currentSource,JSON.stringify(snapshot),mutationId])).rows[0];
  await tx.query('INSERT INTO public_bank_progress_receipts(learner_id,bank_slug,mutation_id,request_hash,saved_revision) VALUES($1,$2,$3,$4,$5)',[learnerId,bank.slug,mutationId,requestHash,entry.revision]);
  return {learnerId,status:'confirmed' as const,savedRevision:entry.revision,entry,sourceRevision:currentSource,clearId:cleared};
 });
}

export async function listPublicBankHistory(runtime:PostgresRuntime,learnerId:string,bank:Bank,cursor=0){
 validBank(bank,bank.slug);if(!Number.isSafeInteger(cursor)||cursor<0||cursor>100000)throw Error('invalid_request');
 return runtime.withTenant({learnerId},async tx=>{
  await tx.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))',['learning-data:'+learnerId]);
  await checkDeletion(tx,learnerId);
  const cleared=await clearId(tx,learnerId);
  const rows=(await tx.query<{bankId:number;sourceRevision:string;roundId:string;savedRevision:number;snapshot:SharedBankProgress;savedAt:string}>(`SELECT bank_id::float8 AS "bankId",source_revision AS "sourceRevision",round_id AS "roundId",saved_revision AS "savedRevision",snapshot,saved_at AS "savedAt" FROM public_bank_progress_history WHERE learner_id=$1 AND bank_slug=$2 ORDER BY saved_at DESC,source_revision,round_id,saved_revision LIMIT 21 OFFSET $3`,[learnerId,bank.slug,cursor])).rows;
  return {learnerId,clearId:cleared,items:rows.slice(0,20),...(rows.length>20?{nextCursor:cursor+20}:{})};
 });
}
