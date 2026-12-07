import {v7 as uuidv7} from 'uuid';
import type {TenantTransaction} from '@/db/postgres/runtime';
import type {extractOriginals} from './import-originals';

type Draft=ReturnType<typeof extractOriginals>[number];
// Only fresh imports enter here. Existing versions and source-answer upgrades
// retain their established recovery path and are never overwritten by this batch.
export async function persistFreshOriginalBatch(tx:TenantTransaction,actor:{workspaceId:string;learnerId:string},originals:readonly Draft[]){
 const rows:Array<{id:string;versionId:string;draft:Draft}>=[],byKey=new Map<string,typeof rows[number]>();
 const missing:string[]=[];let readyCount=0;
 for(const draft of originals){
  const found=byKey.get(draft.rubric.importKey);
  if(found){if(draft.rubric.originalValidationIssue)continue;if(!found.draft.answer.length)missing.push(found.versionId);else readyCount++;continue;}
  const row={id:uuidv7(),versionId:uuidv7(),draft};rows.push(row);byKey.set(draft.rubric.importKey,row);
  if(draft.eligible)readyCount++;else if(!draft.answer.length&&!draft.rubric.originalValidationIssue)missing.push(row.versionId);
 }
 for(let offset=0;offset<rows.length;offset+=128){
 const payload=JSON.stringify(rows.slice(offset,offset+128));
 await tx.query(`INSERT INTO questions(id,workspace_id,origin,type,status,created_by_learner_id)
 SELECT (r->>'id')::uuid,$1,'user',(r->'draft'->>'type')::question_type,'draft',$2 FROM jsonb_array_elements($3::jsonb) r`,[actor.workspaceId,actor.learnerId,payload]);
 await tx.query(`INSERT INTO question_versions(id,workspace_id,question_id,version,stem,options,answer,rubric,difficulty,cognitive_level,confidence,chapter,created_by_learner_id,explanation)
 SELECT (r->>'versionId')::uuid,$1,(r->>'id')::uuid,1,r->'draft'->>'stem',r->'draft'->'options',r->'draft'->'answer',r->'draft'->'rubric',3,'remember',1,r->'draft'->>'chapter',$2,r->'draft'->>'explanation'
 FROM jsonb_array_elements($3::jsonb) r`,[actor.workspaceId,actor.learnerId,payload]);
 await tx.query(`INSERT INTO question_sources(question_version_id,workspace_id,document_version_id,page_id,block_id,bbox,source_quote,source_hash,relation)
 SELECT (r->>'versionId')::uuid,$1,(s->>'document_version_id')::uuid,(s->>'page_id')::uuid,(s->>'block_id')::uuid,s->'bbox',s->>'source_quote',s->>'source_hash',(s->>'relation')::source_relation
 FROM jsonb_array_elements($2::jsonb) r CROSS JOIN LATERAL jsonb_array_elements(r->'draft'->'sources') s`,[actor.workspaceId,payload]);
 await tx.query(`UPDATE questions q SET current_version_id=(r->>'versionId')::uuid FROM jsonb_array_elements($2::jsonb) r WHERE q.id=(r->>'id')::uuid AND q.workspace_id=$1`,[actor.workspaceId,payload]);
 await tx.query(`SELECT publish_learning_question_v1((r->>'versionId')::uuid,'source_import') FROM jsonb_array_elements($1::jsonb) r WHERE (r->'draft'->>'eligible')::boolean`,[payload]);
 }
 return{missing,readyCount};
}
