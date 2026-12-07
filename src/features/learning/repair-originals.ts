import {visualReviewPageNumbers,protectOriginalVisuals} from './source-visual-safety';
import {originalRecognitionSources,type OriginalRecognition} from './original-recognition';
import {v7 as uuidv7} from 'uuid';
import type {TenantTransaction} from '@/db/postgres/runtime';
import type {LearningSource} from './material-batches';
import {extractOriginals,originalInventory} from './import-originals';
import {isGenerationIntent} from './generation-intent';
import {originalAnswerLengths,planOriginalAnswerWork} from './original-answer-plan';
import {originalStructureIssue} from './original-structure';
import type {PdfVisualPage} from '../documents/pdf-visuals';

type Plan={id:string;workspace_id:string;document_version_id:string;generation_intent?:string;requested_count?:number|null;document_kind?:string;original_manifest?:unknown[]};
type Existing={id:string;question_id:string;type:string;stem:string;options:Array<{id:string;text:string}>;answer:string[];status:string;automatic:boolean;rubric:Record<string,unknown>};
const canonical=(text:string)=>text.normalize('NFKC').replace(/\s/g,'');
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);

/** Reconcile automatic imports against frozen evidence. Corrections get new
 * versions; manual edits, historical attempts and paid receipts stay intact. */
export async function repairOriginalImports(tx:TenantTransaction,plan:Plan,learnerId:string,visualPages?:PdfVisualPage[],recognitions:OriginalRecognition[]=[],preserveReady=false){
 const saved=(await tx.query<Existing>(`SELECT v.id,v.question_id,q.type,v.stem,v.options,v.answer,v.rubric,q.status,
  ((v.version=1 OR v.prompt_version='original-answer-v1' OR v.rubric->>'repairVersionId'=v.id::text)
   AND NOT EXISTS(SELECT 1 FROM question_confirmations c WHERE c.question_version_id=v.id)) AS automatic
  FROM questions q JOIN question_versions v ON v.id=q.current_version_id
  WHERE q.workspace_id=$1 AND q.origin='user' AND q.status<>'archived' AND v.rubric ? 'importKey'
  AND EXISTS(SELECT 1 FROM question_sources s WHERE s.question_version_id=v.id AND s.document_version_id=$2)
  FOR UPDATE OF q`,[plan.workspace_id,plan.document_version_id])).rows;
 const frozenSources=(await tx.query<LearningSource>(`SELECT b.document_version_id AS "documentVersionId",b.page_id AS "pageId",b.id AS "blockId",b.bbox,b.image_object_key AS "imageObjectKey",b.source_hash AS "sourceHash",coalesce(nullif(b.text,''),b.markdown,'') AS "sourceQuote",pg.page_number AS "pageNumber",b.block_type AS "blockType",b.heading_level AS "headingLevel",b.markdown,b.reading_order AS "readingOrder"
  FROM blocks b JOIN pages pg ON pg.id=b.page_id JOIN document_versions dv ON dv.id=b.document_version_id
  WHERE b.workspace_id=$1 AND b.document_version_id=$2 AND b.deleted_at IS NULL AND dv.status='ready' ORDER BY pg.page_number,b.reading_order,b.id`,[plan.workspace_id,plan.document_version_id])).rows;
 const sources=originalRecognitionSources(frozenSources,recognitions);
 const coverage=(await tx.query<{parse_coverage:unknown}>('SELECT parse_coverage FROM document_versions WHERE id=$1',[plan.document_version_id])).rows[0]?.parse_coverage;
 const originals=protectOriginalVisuals(extractOriginals(sources,visualPages),sources,visualReviewPageNumbers(coverage));
 if(!originals.length||recognitions.length&&!!plan.original_manifest?.length&&originalInventory(sources,originals).length!==plan.original_manifest.length)return;
 const claimed=new Set<string>(),missing:string[]=[],manualKeys=new Map<string,string>();
 let readyCount=0,corrected=0,created=0;
 for(const draft of originals){
  const candidates=saved.filter(old=>!claimed.has(old.id));
  const byKey=candidates.filter(old=>old.rubric.importKey===draft.rubric.importKey);
  const byStem=candidates.filter(old=>canonical(old.stem)===canonical(draft.stem));
  const number=draft.rubric.originalNumber;
  const byNumber=number!==null&&originals.filter(q=>q.rubric.originalNumber===number&&q.rubric.originalSection===draft.rubric.originalSection).length===1
   ?candidates.filter(old=>old.rubric.originalNumber===number&&old.rubric.originalSection===draft.rubric.originalSection):[];
  const old=byKey.length===1?byKey[0]:byStem.length===1?byStem[0]:byNumber.length===1?byNumber[0]:undefined;
  if(old)claimed.add(old.id);
  if(old&&(old.automatic===false||(preserveReady||Array.isArray(old.rubric.originalRecognition))&&old.status==='ready')){
   if(typeof old.rubric.importKey==='string')manualKeys.set(draft.rubric.importKey,old.rubric.importKey);
   if(old.status==='ready')readyCount++;
   continue;
  }
  // A prior solved answer is reusable only for an unchanged, sound question.
  const reuse=old&&!draft.answer.length&&!draft.rubric.originalValidationIssue
   &&old.stem===draft.stem&&same(old.options,draft.options)&&old.type===draft.type
   &&old.answer.length>0&&!originalStructureIssue(old.rubric);
  const answer=reuse?old.answer:draft.answer;
  const rubric={...draft.rubric,...(reuse?{answerOrigin:old.rubric.answerOrigin,
   answerValidation:old.rubric.answerValidation,gradingMode:old.rubric.gradingMode}:{} )};
  const ready=draft.eligible||!!reuse&&old.rubric.answerValidation!=='disagreed';
  if(old&&old.stem===draft.stem&&same(old.options,draft.options)&&same(old.answer,answer)
   &&old.type===draft.type&&old.rubric.importKey===draft.rubric.importKey
   &&same(old.rubric.originalWarnings,rubric.originalWarnings)&&same(old.rubric.originalFigures,rubric.originalFigures)
   &&old.rubric.originalValidationIssue===rubric.originalValidationIssue){
   if((old.status==='ready')!==ready)await tx.query("UPDATE questions SET status=$2 WHERE id=$1",[old.question_id,ready?'ready':'draft']);
   if(ready)readyCount++;else if(!answer.length&&!rubric.originalValidationIssue)missing.push(old.id);
   continue;
  }
  const sameIdentity=old&&old.type===draft.type;
  if(old&&!sameIdentity)claimed.delete(old.id);
  const questionId=sameIdentity?old.question_id:uuidv7(),versionId=uuidv7();
  if(!sameIdentity){await tx.query("INSERT INTO questions(id,workspace_id,origin,type,status,created_by_learner_id) VALUES($1,$2,'user',$3,'draft',$4)",[questionId,plan.workspace_id,draft.type,learnerId]);created++;}
  else corrected++;
  await tx.query(`INSERT INTO question_versions(id,workspace_id,question_id,version,stem,options,answer,rubric,difficulty,cognitive_level,confidence,chapter,created_by_learner_id,explanation)
   SELECT $1,$2,$3,coalesce(max(version),0)+1,$4,$5::jsonb,$6::jsonb,$7::jsonb,3,'remember',1,$8,$9,$10 FROM question_versions WHERE question_id=$3`,
   [versionId,plan.workspace_id,questionId,draft.stem,JSON.stringify(draft.options),JSON.stringify(answer),JSON.stringify({...rubric,repairVersionId:versionId,...(old?{repairedFromVersion:old.id}:{}),repairReason:'original_source_reconciled'}),draft.chapter??null,learnerId,draft.explanation??null]);
  for(const source of draft.sources)await tx.query(`INSERT INTO question_sources(question_version_id,workspace_id,document_version_id,page_id,block_id,bbox,source_quote,source_hash,relation) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)`,[versionId,plan.workspace_id,source.document_version_id,source.page_id,source.block_id,JSON.stringify(source.bbox),source.source_quote,source.source_hash,source.relation]);
  await tx.query("UPDATE questions SET current_version_id=$1,status='draft',type=$3 WHERE id=$2",[versionId,questionId,draft.type]);
  if(ready){await tx.query("SELECT publish_learning_question_v1($1,'source_import')",[versionId]);readyCount++;}
  else if(!answer.length&&!rubric.originalValidationIssue)missing.push(versionId);
 }
 // Superseded merged occurrences stop entering new practice, without deleting
 // the versions referenced by attempts or changing the outcome of old jobs.
 const superseded=saved.filter(old=>old.automatic!==false&&!claimed.has(old.id));
 for(const old of superseded){
  const retired=uuidv7();
  await tx.query(`INSERT INTO question_versions(id,workspace_id,question_id,version,stem,options,answer,rubric,difficulty,cognitive_level,confidence,chapter,created_by_learner_id,explanation,prompt_version)
   SELECT $1,workspace_id,question_id,version+1,stem,options,answer,(rubric-'importKey')||$2::jsonb,difficulty,cognitive_level,confidence,chapter,$3,explanation,'original-structure-retired-v1' FROM question_versions WHERE id=$4`,[retired,JSON.stringify({originalSuperseded:true,repairedFromVersion:old.id,repairVersionId:retired}),learnerId,old.id]);
  await tx.query(`INSERT INTO question_sources(question_version_id,workspace_id,document_version_id,page_id,block_id,bbox,source_quote,source_hash,relation)
   SELECT $1,workspace_id,document_version_id,page_id,block_id,bbox,source_quote,source_hash,relation FROM question_sources WHERE question_version_id=$2`,[retired,old.id]);
  await tx.query("UPDATE questions SET current_version_id=$1,status='draft' WHERE id=$2 AND workspace_id=$3",[retired,old.question_id,plan.workspace_id]);
 }
 const inventory=originalInventory(sources,originals).map(item=>item.importKey&&manualKeys.has(item.importKey)
  ?{...item,importKey:manualKeys.get(item.importKey)!,issue:null}:item);
 await tx.query('UPDATE learning_preparations SET original_manifest=$2::jsonb,target_count=$3 WHERE id=$1',[plan.id,JSON.stringify(inventory),inventory.length]);
 const scheduled=(await tx.query<{id:string}>(`SELECT unnest(original_version_ids) AS id FROM learning_batches WHERE preparation_id=$1`,[plan.id])).rows;
 const assigned=new Set(scheduled.map(row=>row.id));
 const intent=plan.document_kind==='questions'?'coverage':isGenerationIntent(plan.generation_intent)?plan.generation_intent:'round';
 const work=planOriginalAnswerWork(missing.filter(id=>!assigned.has(id)),readyCount,{intent,count:plan.requested_count??undefined,lengths:await originalAnswerLengths(tx,missing)});
 if(work.batches.length){
  const ordinal=Number((await tx.query<{next:number}>('SELECT coalesce(max(ordinal),-1)+1 AS next FROM learning_batches WHERE preparation_id=$1',[plan.id])).rows[0].next);
  for(const [index,ids] of work.batches.entries())await tx.query(`INSERT INTO learning_batches(preparation_id,workspace_id,ordinal,title,requested_count,sources,original_version_ids) VALUES($1,$2,$3,'恢复原题答案',$4,'[]',$5::uuid[])`,[plan.id,plan.workspace_id,ordinal+index,ids.length,ids]);
 }
 return {readyCount,targetCount:inventory.length,corrected,created,superseded:superseded.length,missingCount:missing.length};
}
