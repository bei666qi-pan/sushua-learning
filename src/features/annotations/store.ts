import type {PostgresRuntime,TenantContext,TenantTransaction} from '@/db/postgres/runtime';
import {applyOperation,emptyDocument,scopeKey,validScope,validOperation,type AnnotationDocument,type AnnotationScope,type AnnotationOperation} from './model';
export type AnnotationResult={document:AnnotationDocument;operations:{revision:number;operation:AnnotationOperation}[];acknowledged:string[];reset?:boolean};
export function createAnnotationStore(runtime:PostgresRuntime){
 async function readIn(tx:TenantTransaction,actor:TenantContext,scope:AnnotationScope,since=0):Promise<AnnotationResult>{
  const key=scopeKey(scope);
  const rows=await tx.query<{document:AnnotationDocument;revision:number}>('SELECT document,revision FROM annotation_documents WHERE learner_id=$1 AND scope_key=$2',[actor.learnerId,key]);
  const ops=await tx.query<{revision:number;operation:AnnotationOperation}>('SELECT revision,operation FROM annotation_operations WHERE learner_id=$1 AND scope_key=$2 AND revision>$3 ORDER BY revision',[actor.learnerId,key,since]);
  return {document:rows.rows[0]?{...rows.rows[0].document,revision:rows.rows[0].revision}:emptyDocument(),operations:ops.rows,acknowledged:[],reset:since>0&&ops.rows.length!==(rows.rows[0]?.revision??0)-since};
 }
 return {
  read(actor:TenantContext,scope:AnnotationScope,since=0){return runtime.withTenant(actor,tx=>readIn(tx,actor,scope,since));},
  write(actor:TenantContext,scope:AnnotationScope,operations:AnnotationOperation[]):Promise<AnnotationResult>{
   if(!validScope(scope)||!operations.length||operations.length>100||!operations.every(validOperation))throw Error('invalid_annotation');
   return runtime.withTenant(actor,async tx=>{
    const key=scopeKey(scope);
    await tx.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))',[`annotation-owner:${actor.learnerId}`]);
    const claimed=await tx.query('SELECT 1 FROM annotation_claims WHERE guest_learner_id=$1 AND scope_key IN ($2,$3)',[actor.learnerId,key,scope.kind!=='bank'?`workspace:${scope.workspaceId}`:key]);
    if(claimed.rows.length)throw Error('learner_changed');
    // One lock per learner and question also serializes the initial insert.
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`annotation:${actor.learnerId}:${key}`]);
    await tx.query('INSERT INTO annotation_documents(learner_id,scope_key,scope,workspace_id,question_version_id,document) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',[actor.learnerId,key,JSON.stringify(scope),scope.kind!=='bank'?scope.workspaceId:null,scope.kind==='workspace'?scope.versionId:null,JSON.stringify(emptyDocument())]);
    const row=(await tx.query<{document:AnnotationDocument;revision:number}>('SELECT document,revision FROM annotation_documents WHERE learner_id=$1 AND scope_key=$2 FOR UPDATE',[actor.learnerId,key])).rows[0];
    let document=row.document,revision=row.revision;
    for(const op of operations){
     const old=await tx.query<{same:boolean}>('SELECT operation=$4::jsonb AS same FROM annotation_operations WHERE learner_id=$1 AND scope_key=$2 AND operation_id=$3',[actor.learnerId,key,op.id,JSON.stringify(op)]);
     if(old.rows.length){if(!old.rows[0].same)throw Error('annotation_idempotency_conflict');continue;}
     document=applyOperation(document,op);revision++;
     if(JSON.stringify(document).length>8_000_000)throw Error('annotation_full');
     await tx.query('INSERT INTO annotation_operations(learner_id,scope_key,operation_id,revision,operation) VALUES($1,$2,$3,$4,$5)',[actor.learnerId,key,op.id,revision,JSON.stringify(op)]);
    }
    document={...document,revision};
    await tx.query('UPDATE annotation_documents SET document=$3,revision=$4,updated_at=now() WHERE learner_id=$1 AND scope_key=$2',[actor.learnerId,key,JSON.stringify(document),revision]);
    return {document,operations:[],acknowledged:operations.map(o=>o.id),reset:false} satisfies AnnotationResult;
   });
  }
 };
}
