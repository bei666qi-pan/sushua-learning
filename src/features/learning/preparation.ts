import {isLocale} from '@/i18n/locale';
import {materialSummaryKey} from '../courses/material-notes-store';
import {withGenerationLocale} from '@/i18n/generation';
import {isImageEvidence} from '../documents/image-evidence';
import {buildFundedMaterialBatches} from './funded-material-batches';
import {addImageFallback,isImageBatch} from './image-generation-plan';
import {visualReviewPageNumbers,safeQuestionSources,protectOriginalVisuals} from './source-visual-safety';
import type {OriginalRecoveryProgress} from './original-recovery';
import {ensureMaterialNote} from '../courses/material-notes-store';
import type {NoteSettings} from '../courses/progressive-model';
import {hasDuplicatedGlyphs} from '../documents/source-text-quality';
import {isQuestionMode,resolveQuestionMode,type QuestionMode} from './question-mode';
import {questionTypesForMode} from '../questions/generation-question-types';
import {readLearnerQueue} from '../capacity/learner-queue';
import type {QueueStatus} from '../capacity/queue-status';
import {persistFreshOriginalBatch} from './persist-original-batch';
import {originalStructureIssue} from './original-structure';
import {ownedClassCheckQuestionTypes} from '@/features/courses/class-checks-generation';
import {resolveUploadPurpose} from '../uploads/upload-purpose';
import {assertCapacityAvailable} from '../capacity/server';
import {publicationRevision} from './publication-revision';
import {measureLatency,withLatencyTrace} from '../observability/latency-trace';
import {classifyParsedContent,type DocumentKind} from './document-kind';
import {repairOriginalImports} from './repair-originals';
import {createJobModule,envelopeFromRaw} from '../jobs/job-module';
import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {noteCanRetrySql,noteOutcomeUnconfirmedSql} from '@/features/courses/note-retry-sql';
import type {GenerationDifficulty} from '../generation/difficulty';
import {requireSiteOrTaskConsent} from '../ai/site-consent';
import {buildMaterialBatches,materialSourcesWithoutOriginalBlocks,toChunkRecords,type LearningSource} from './material-batches';
import {isGenerationIntent,requestedCount,type GenerationIntent} from './generation-intent';
import {resolveGenerationStrategy,type GenerationStrategy} from './generation-strategy';
import {extractOriginals,originalInventory,type OriginalInventoryItem} from './import-originals';
import {originalAnswerLengths,planOriginalAnswerWork,planRemainingOriginalAnswerWork} from './original-answer-plan';
import {batchOutcome,preparationTerminal,refillDecision,type PreparationState} from './lifecycle';
import {createQuestionGenerationRequestModule} from '../questions/question-generation-request-module';
import {createQuestionReadModule} from '../questions/question-read-module';
import {validateGroundedQuestionDraft} from '../questions/grounded-question-draft-validator';
import type {JobDispatcher} from '../jobs/job-dispatcher';
export type LearningActor={learnerId:string;workspaceId:string};
type OriginalDraft=ReturnType<typeof extractOriginals>[number];
type PlanRow={output_locale?:string;original_recovery?:OriginalRecoveryProgress;original_repair_requested?:boolean;generate_questions?:boolean;generate_notes?:boolean;question_mode?:QuestionMode|null;lease_token?:string;round_number?:number;request_key?:string;document_kind?:DocumentKind;plan_snapshot?:Record<string,unknown>|null;original_manifest?:OriginalInventoryItem[];id:string;workspace_id:string;document_version_id:string;learner_id:string;state:PreparationState;target_count:number;target_questions?:number|null;difficulty:GenerationDifficulty;generation_intent:GenerationIntent;requested_count:number|null;generation_strategy?:string;error_code:string|null};
type BatchRow={preparation_id:string;ordinal:number;title:string;requested_count:number;sources:LearningSource[];job_id:string|null;state:PreparationState;error_code:string|null;retry:number;retained_version_ids:string[];original_version_ids:string[]};
export type OriginalInventoryView=OriginalInventoryItem & {state:'imported'|'review'|'pending'|'failed';questionVersionId?:string};
export type PreparationView={originalRecovery?:OriginalRecoveryProgress;generateQuestions?:boolean;generateNotes?:boolean;notes?:{id:string;state:string;error?:string;canRetry?:boolean;deliveredRange?:{sourceChars:number;parts:number};errorCode?:string;resumeRequestId?:string;resumeWork?:{source:'course'|'work'|'job';id:string};noteId?:string;href?:string};questionMode?:QuestionMode;recognitionNotice?:{pageCount:number;budgetLimited:boolean;sourceTextUnreliable?:boolean};queue?:QueueStatus;documentKind?:DocumentKind;traceId?:string;resultRevision?:string;materialGeneration?:boolean;roundQuestionVersionIds?:string[];canRetry?:boolean;canContinue?:boolean;isContinuation?:boolean;roundReadyCount?:number;roundTargetCount?:number;difficulty?:GenerationDifficulty;generationPhase?:'generating'|'checking';documentStatus?:string;parseCoverage?:{totalPages:number;skippedPages:number;visualReviewPages?:number;complete:boolean};missingCount?:number;chapterCoverage?:{candidate:number;published:number};originalInventory?:OriginalInventoryView[];verifiedCount?:number;reviewCount?:number;id:string;workspaceId:string;documentVersionId:string;title:string;filename:string;assetId?:string;pageCount:number;state:PreparationState;targetCount:number;readyCount:number;reviewedCount?:number;refillAttempts?:number;pendingCount:number;questionVersionIds:string[];readable:boolean;errorCode:string|null;failureStage?:'scan'|'parse'|'generation';generationIntent?:GenerationIntent;generationStrategy?:GenerationStrategy;requestedCount?:number;chapters:Array<{title:string;state:PreparationState;count:number}>;learnHref:string};
export const originalBatchSummarySql=`WITH batch_versions AS (
 SELECT b.ordinal,unnest(b.retained_version_ids) AS id
 FROM learning_batches b WHERE b.preparation_id=$1
 UNION
 SELECT b.ordinal,v.id
 FROM learning_batches b
 JOIN ai_generations g ON g.job_id=b.job_id
 JOIN question_versions v ON v.ai_generation_id=g.id
 WHERE b.preparation_id=$1
), batch_counts AS (
 SELECT bv.ordinal,count(DISTINCT q.id) AS count
 FROM batch_versions bv
 JOIN questions q ON q.current_version_id=bv.id AND q.status='ready'
 GROUP BY bv.ordinal
)
SELECT b.title,b.state,b.error_code,b.retry,j.progress->>'messageCode' AS message_code,coalesce(c.count,0)::text AS count
FROM learning_batches b
LEFT JOIN jobs j ON j.id=b.job_id
LEFT JOIN batch_counts c ON c.ordinal=b.ordinal
WHERE b.preparation_id=$1 ORDER BY b.ordinal`;
const validId=(v:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
type ExistingOriginal={id:string;answer:unknown;importKey:string|null;stem:string;options:unknown;status:string;rubric?:{answerValidation?:string}};
function answerCount(answer:unknown){return Array.isArray(answer)?answer.length:answer==null||answer===''?0:1;}
export function needsOriginalExtension(plan:{plan_snapshot?:unknown;original_manifest?:unknown[]}){
 return !plan.plan_snapshot&&!(plan.original_manifest?.length);
}
export function usesOriginalQuestionPath(kind:DocumentKind|undefined,originalCount:number){
 return kind!=='material'&&originalCount>0;
}
export function shouldRetryQualityFilteredBatch(batch:{error_code:string|null;retry:number}){
 return ['question_generation_validation_failed','invalid_output','quality_filtered'].includes(batch.error_code??'')&&batch.retry<1;
}
export function isRetryableBatchState(state:PreparationState){return ['failed','paused','partial'].includes(state);}
export function usesMaterialRetryPath(
 plan:{plan_snapshot?:unknown;document_kind?:DocumentKind},
 batches:ReadonlyArray<{sources?:unknown[];original_version_ids?:unknown[]}>,
){
 if(plan.plan_snapshot||plan.document_kind==='material')return true;
 return batches.some(batch=>Array.isArray(batch.sources)&&batch.sources.length>0&&!(batch.original_version_ids?.length));
}
export function preparationFailureEvent(cause:unknown,plan:{id:string;workspace_id:string;document_version_id:string}){
 const error=cause&&typeof cause==='object'?cause as {name?:unknown;code?:unknown;constraint?:unknown;table?:unknown}:{};
 const safe=(value:unknown,pattern:RegExp)=>typeof value==='string'&&pattern.test(value)?value:undefined;
 return {event:'learning_preparation_failure',preparationId:plan.id,workspaceId:plan.workspace_id,documentVersionId:plan.document_version_id,
  errorClass:safe(error.name,/^[A-Za-z][A-Za-z0-9_.-]{0,79}$/)??'unknown',
  ...(safe(error.code,/^[A-Za-z0-9_.-]{1,40}$/)?{databaseCode:error.code as string}:{}),
  ...(safe(error.constraint,/^[A-Za-z0-9_.-]{1,120}$/)?{constraint:error.constraint as string}:{}),
  ...(safe(error.table,/^[A-Za-z0-9_.-]{1,120}$/)?{table:error.table as string}:{}),
 };
}
export function remainingGenerationSources(sources:LearningSource[],completedItemIds:ReadonlySet<string>){
 return sources.flatMap(source=>{
  const items=source.generationItems?.filter(item=>!completedItemIds.has(item.id));
  return items?.length?[{...source,generationItems:items}]:[];
 });
}
export function capRequestedCountToAttemptBudget(requested:number,maxAttempts:number,usedAttempts:number){
 if(!Number.isFinite(requested)||!Number.isFinite(maxAttempts)||!Number.isFinite(usedAttempts))return 0;
 return Math.max(0,Math.min(Math.floor(requested),Math.floor(maxAttempts)-Math.floor(usedAttempts)));
}
export function limitGenerationSources(sources:LearningSource[],limit:number){
 const ordered=[...new Map(sources.flatMap(source=>source.generationItems??[]).map(item=>[item.id,item])).values()].sort((a,b)=>a.ordinal-b.ordinal);
 const selected=new Set(ordered.slice(0,Math.max(0,Math.floor(limit))).map(item=>item.id));
 return sources.flatMap(source=>{
  const items=source.generationItems?.filter(item=>selected.has(item.id));
  return items?.length?[{...source,generationItems:items}]:[];
 });
}
export async function upsertOriginalQuestions(tx:TenantTransaction,actor:LearningActor,documentVersionId:string,originals:readonly OriginalDraft[]){
 const existing=await tx.query<ExistingOriginal>(`SELECT v.id,v.answer,v.rubric,v.rubric->>'importKey' AS "importKey",v.stem,v.options,q.status FROM questions q JOIN question_versions v ON v.id=q.current_version_id JOIN question_sources s ON s.question_version_id=v.id WHERE q.workspace_id=$1 AND s.document_version_id=$2 AND q.status<>'archived'`,[actor.workspaceId,documentVersionId]);
 const byKey=new Map<string,ExistingOriginal>();
 for(const row of existing.rows){
  if(row.importKey)byKey.set(row.importKey,row);
 }
 const upgradeCandidates=new Map<string,ExistingOriginal & {question_id:string;answerOrigin:string}|null>();
 if(originals.some(q=>q.eligible&&q.answer.length)){
  const candidates=await tx.query<ExistingOriginal & {question_id:string;answerOrigin:string}>(`/* original_source_upgrade_candidates */
   SELECT v.id,v.question_id,v.stem,v.options,v.answer,q.status,v.rubric->>'importKey' AS "importKey",v.rubric->>'answerOrigin' AS "answerOrigin"
   FROM questions q JOIN question_versions v ON v.id=q.current_version_id
   WHERE q.workspace_id=$1 AND q.origin='user' AND q.status<>'archived' AND v.rubric ? 'importKey'
   AND NOT EXISTS(SELECT 1 FROM question_sources s WHERE s.question_version_id=v.id AND s.document_version_id=$2)
   AND ((v.version=1 AND v.rubric->>'answerOrigin'='missing')
    OR (v.rubric->>'answerOrigin'='ai_solved' AND v.prompt_version='original-answer-v1' AND (
     EXISTS(SELECT 1 FROM original_answer_requests ar WHERE ar.workspace_id=q.workspace_id AND v.id=ANY(ar.published_version_ids))
     OR EXISTS(SELECT 1 FROM question_versions ov JOIN jobs j ON j.workspace_id=ov.workspace_id AND j.id::text=v.rubric->>'answerCompletionJobId' AND j.type='question.answer'
      WHERE ov.id::text=v.rubric->>'originalVersionId' AND ov.question_id=q.id AND v.version=ov.version+1))))
   FOR UPDATE OF q`,[actor.workspaceId,documentVersionId]);
  for(const row of candidates.rows){if(row.answerOrigin==='source')continue;const key=`${row.stem}\0${JSON.stringify(row.options)}`;upgradeCandidates.set(key,upgradeCandidates.has(key)?null:row);}
 }
 if(!existing.rows.length&&!upgradeCandidates.size&&originals.length>1)return persistFreshOriginalBatch(tx,actor,originals);
 const missing:string[]=[];
 let readyCount=0;
 for(const q of originals){
  const found=q.rubric.importKey?byKey.get(q.rubric.importKey):undefined;
  if(found){
   if(q.rubric.originalValidationIssue||originalStructureIssue(found.rubric)||found.rubric?.answerValidation==='disagreed'){
    if(found.status==='ready')await tx.query("UPDATE questions SET status='draft' WHERE current_version_id=$1",[found.id]);
    continue;
   }
   if(!answerCount(found.answer))missing.push(found.id);
   else{
    if(found.status!=='ready')await tx.query("SELECT publish_learning_question_v1($1,'source_import')",[found.id]);
    readyCount++;
   }
   continue;
  }
  const candidate=q.eligible&&q.answer.length?upgradeCandidates.get(`${q.stem}\0${JSON.stringify(q.options)}`):undefined;
  const upgrade=candidate&&(candidate.answerOrigin!=='source'||JSON.stringify(candidate.answer)===JSON.stringify(q.answer))?candidate:undefined;
  if(upgrade)upgradeCandidates.delete(`${q.stem}\0${JSON.stringify(q.options)}`);
  const id=upgrade?.question_id??uuidv7(),version=uuidv7();
  if(!upgrade)await tx.query(`INSERT INTO questions(id,workspace_id,origin,type,status,created_by_learner_id) VALUES($1,$2,'user',$3,'draft',$4)`,[id,actor.workspaceId,q.type,actor.learnerId]);
  await tx.query(`INSERT INTO question_versions(id,workspace_id,question_id,version,stem,options,answer,rubric,difficulty,cognitive_level,confidence,chapter,created_by_learner_id,explanation) VALUES($1,$2,$3,(SELECT coalesce(max(version),0)+1 FROM question_versions WHERE question_id=$3),$4,$5::jsonb,$6::jsonb,$9::jsonb,3,'remember',1,$7,$8,$10)`,[version,actor.workspaceId,id,q.stem,JSON.stringify(q.options),JSON.stringify(q.answer),q.chapter??null,actor.learnerId,JSON.stringify({...q.rubric,...(upgrade?{recoveredSourceFromVersion:upgrade.id}:{})}),q.explanation??null]);
  for(const s of q.sources)await tx.query(`INSERT INTO question_sources(question_version_id,workspace_id,document_version_id,page_id,block_id,bbox,source_quote,source_hash,relation) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)`,[version,actor.workspaceId,s.document_version_id,s.page_id,s.block_id,JSON.stringify(s.bbox),s.source_quote,s.source_hash,s.relation]);
  await tx.query("UPDATE questions SET current_version_id=$1,type=$3,status='draft' WHERE id=$2",[version,id,q.type]);
  const created:ExistingOriginal={id:version,answer:q.answer,importKey:q.rubric.importKey??null,stem:q.stem,options:q.options,status:q.eligible?'ready':'draft'};
  if(q.rubric.importKey)byKey.set(q.rubric.importKey,created);
  if(q.eligible){await tx.query("SELECT publish_learning_question_v1($1,'source_import')",[version]);readyCount++;}
  else if(!q.answer.length&&!q.rubric.originalValidationIssue)missing.push(version);
 }
 return {missing,readyCount};
}
const isEnergyError=(code?:string|null)=>code==='energy_insufficient'||code==='energy_confirmation_required';
export function documentHasLearnablePages(status:string,pageCount:number){
 return Number(pageCount)>0&&(status==='ready'||status==='parsing');
}
export function visiblePreparationError(state:PreparationState,documentError?:string|null,outcomeError?:string|null,batchError?:string|null){
 if(state==='complete')return null;
 return documentError??outcomeError??batchError??null;
}
const readyQuestionCountSql=`SELECT count(DISTINCT visible.id)::text AS n FROM (
 SELECT q.id FROM learning_generation_items i
 JOIN question_versions iv ON iv.id=i.question_version_id
 JOIN questions q ON q.id=iv.question_id AND q.status='ready' AND NOT q.excluded_from_practice
 WHERE i.preparation_id=$1
 UNION ALL
 SELECT q.id FROM questions q JOIN question_versions v ON v.id=q.current_version_id
 WHERE q.workspace_id=$2 AND q.origin='user' AND q.status='ready' AND NOT q.excluded_from_practice
  AND v.rubric ? 'importKey' AND EXISTS(
   SELECT 1 FROM question_versions sv JOIN question_sources s ON s.question_version_id=sv.id
   WHERE sv.question_id=q.id AND s.document_version_id=$3)
) visible`;
export function createLearningPreparation(runtime:PostgresRuntime,options:{recoverOriginals?:(plan:PlanRow,dispatcher:Pick<JobDispatcher,'dispatch'>)=>Promise<boolean>;recoverOriginalVisuals?:(runtime:PostgresRuntime,actor:LearningActor,document:string,signal:AbortSignal)=>Promise<import('../documents/pdf-visuals').PdfVisualPage[]|undefined>}={}){
 const jobs=createJobModule(runtime);const requests=createQuestionGenerationRequestModule(runtime);const reader=createQuestionReadModule(runtime);
 async function sourceFailure(tx:TenantTransaction,actor:LearningActor,document:string){
  const latest=(await tx.query<{type:'file.scan'|'document.parse';state:string;error_code:string|null}>(`SELECT type,state,error_code FROM jobs
   WHERE workspace_id=$1 AND ((type='document.parse' AND resource_id=$2)
    OR (type='file.scan' AND resource_id IN(SELECT id FROM source_assets WHERE document_version_id=$2)))
   ORDER BY requested_at DESC,id DESC LIMIT 1`,[actor.workspaceId,document])).rows[0];
  return latest&&['failed','dead_lettered','cancelled'].includes(latest.state)?latest:undefined;
 }
 async function authorize(tx:TenantTransaction,actor:LearningActor,document:string){
  const row=await tx.query(`SELECT dv.id FROM document_versions dv JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL JOIN workspaces w ON w.id=dv.workspace_id AND w.deleted_at IS NULL JOIN workspace_members m ON m.workspace_id=w.id AND m.learner_id=$1 AND m.role IN ('owner','editor') WHERE dv.id=$2 AND dv.workspace_id=$3`,[actor.learnerId,document,actor.workspaceId]);
  if(!row.rows.length)throw Error('learning_not_found');
 }
 async function ensure(actor:LearningActor,document:string,difficulty:GenerationDifficulty=3,options?:{intent?:GenerationIntent;count?:number;strategy?:unknown;questionMode?:QuestionMode;documentKind?:DocumentKind;courseRequestId?:string;generateQuestions?:boolean;generateNotes?:boolean;noteSettings?:NoteSettings}){
  await assertCapacityAvailable();
  if(options?.questionMode!==undefined&&!isQuestionMode(options.questionMode))throw Error('invalid_learning_request');
  if(![actor.learnerId,actor.workspaceId,document].every(validId)||![1,3,5].includes(difficulty))throw Error('invalid_learning_request');
  await runtime.withTenant(actor,async tx=>{
   await authorize(tx,actor,document);await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
   await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`learning:${actor.workspaceId}:${document}`]);
   const latest=(await tx.query<PlanRow>('SELECT * FROM learning_preparations WHERE workspace_id=$1 AND document_version_id=$2 ORDER BY round_number DESC,created_at DESC LIMIT 1 FOR UPDATE',[actor.workspaceId,document])).rows[0];
   // Recovery is a replay, never a settings update. Only historical unresolved
   // auto tasks may accept their first explicit choice before work has started.
   if(latest){
    if(options?.courseRequestId)await tx.query('SELECT link_console_course_preparation_v1($1,$2,false)',[options.courseRequestId,latest.id]);
    if(latest.document_kind==='auto'&&latest.state==='paused'&&latest.error_code==='document_kind_uncertain'&&!latest.plan_snapshot&&options?.documentKind&&options.documentKind!=='auto'){
     await tx.query("UPDATE learning_preparations SET document_kind=$2,generation_intent=CASE WHEN $2='questions' THEN 'coverage' ELSE generation_intent END,requested_count=CASE WHEN $2='questions' THEN NULL ELSE requested_count END,state='waiting',error_code=NULL,lease_until=NULL WHERE id=$1",[latest.id,options.documentKind]);
    }
    return;
   }
   const upload=(await tx.query<{manual_mode:string|null}>(`SELECT d.manual_mode FROM documents d JOIN document_versions v ON v.document_id=d.id WHERE v.id=$1`,[document])).rows[0];
   const previous=(await tx.query<PlanRow>(`SELECT p.* FROM learning_preparations p JOIN document_versions old ON old.id=p.document_version_id JOIN document_versions current ON current.document_id=old.document_id WHERE current.id=$1 AND old.id<>current.id AND p.workspace_id=$2 ORDER BY old.version DESC,p.round_number DESC,p.created_at DESC LIMIT 1`,[document,actor.workspaceId])).rows[0];
   const kind=resolveUploadPurpose(previous?.document_kind??options?.documentKind,upload?.manual_mode);
   const intent=kind==='questions'?'coverage':previous?.generation_intent??(isGenerationIntent(options?.intent)?options.intent:'round');
   const count=kind==='questions'?null:requestedCount(intent,previous?.requested_count??options?.count)??null;
   const strategy=resolveGenerationStrategy(previous?.generation_strategy??options?.strategy);
   const questionMode=previous?previous.question_mode??'objective':resolveQuestionMode(options?.questionMode);
   const generateQuestions=kind==='questions'||(previous?.generate_questions??options?.generateQuestions??true);
   const generateNotes=kind!=='questions'&&(previous?.generate_notes??options?.generateNotes??false);
   if(!generateQuestions&&!generateNotes)throw Error('invalid_learning_request');
   if(generateNotes){
    const inherited=previous?(await tx.query<{settings:unknown}>(`SELECT input->'noteSettings' AS settings FROM course_jobs WHERE workspace_id=$1 AND learner_id=$2 AND request_key=$3`,[actor.workspaceId,actor.learnerId,materialSummaryKey(previous.document_version_id,isLocale(previous.output_locale)?previous.output_locale:'zh-CN')])).rows[0]?.settings:undefined;
    await ensureMaterialNote(tx,actor,document,inherited??options?.noteSettings,true);
   }
   const preparationId=uuidv7();
   await tx.query(`INSERT INTO learning_preparations(id,workspace_id,document_version_id,learner_id,difficulty,generation_intent,requested_count,generation_strategy,document_kind,question_mode,generate_questions,generate_notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(workspace_id,document_version_id,request_key) DO NOTHING`,[preparationId,actor.workspaceId,document,actor.learnerId,previous?.difficulty??difficulty,intent,count,strategy,kind,questionMode,generateQuestions,generateNotes]);
   if(options?.courseRequestId)await tx.query('SELECT link_console_course_preparation_v1($1,$2,true)',[options.courseRequestId,preparationId]);
  });
  return read(actor,document);
 }
 async function useMaterial(actor:LearningActor,document:string){
  await assertCapacityAvailable();
  await runtime.withTenant(actor,async tx=>{
   await authorize(tx,actor,document);await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
   await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`learning:${actor.workspaceId}:${document}`]);
   const previous=(await tx.query<PlanRow>('SELECT * FROM learning_preparations WHERE workspace_id=$1 AND document_version_id=$2 ORDER BY round_number DESC,created_at DESC LIMIT 1 FOR UPDATE',[actor.workspaceId,document])).rows[0];
   if(previous?.document_kind==='material'&&previous.request_key?.startsWith('material-from-empty-originals:'))return;
   if(!previous||previous.document_kind!=='questions'||previous.state!=='failed'||previous.error_code!=='original_questions_not_found')throw Error('learning_purpose_change_not_allowed');
   await tx.query(`INSERT INTO learning_preparations(id,workspace_id,document_version_id,learner_id,difficulty,generation_intent,requested_count,generation_strategy,document_kind,request_key,round_number,question_mode) VALUES($1,$2,$3,$4,3,'round',NULL,'coverage','material',$5,$6,'auto') ON CONFLICT(workspace_id,document_version_id,request_key) DO NOTHING`,[uuidv7(),actor.workspaceId,document,actor.learnerId,`material-from-empty-originals:${previous.id}`,(previous.round_number??0)+1]);
  });return read(actor,document);
 }
 async function read(actor:LearningActor,document?:string):Promise<PreparationView>{
  return runtime.withTenant(actor,async tx=>{
   const result=await tx.query<PlanRow & {recognition_notice?:{pageCount:number;budgetLimited:boolean};title:string;filename:string;document_status:string;page_count:string;asset_id:string|null;parse_coverage:{totalPages:number;skippedPages:number;visualReviewPages?:number;complete:boolean}|null}>(`SELECT p.*,read_document_ocr_notice_v1(p.document_version_id) AS recognition_notice,dv.parse_coverage,w.title,d.filename,(SELECT sa.id FROM source_assets sa WHERE sa.document_version_id=dv.id AND sa.kind='original' LIMIT 1) AS asset_id,dv.status AS document_status,(SELECT count(*) FROM pages pg WHERE pg.document_version_id=dv.id) AS page_count FROM learning_preparations p JOIN workspaces w ON w.id=p.workspace_id JOIN document_versions dv ON dv.id=p.document_version_id JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL WHERE p.workspace_id=$1 AND ($2::uuid IS NULL OR p.document_version_id=$2) ORDER BY p.created_at DESC LIMIT 1`,[actor.workspaceId,document??null]);
   const p=result.rows[0];if(!p)throw Error('learning_not_found');
   const [questions,batches]=await Promise.all([
    tx.query<{id:string;status:string;excluded?:boolean;reviewed:boolean;answerCount:number;preparation_id?:string;rubric:{importKey?:string;answerValidation?:string}}>(`SELECT DISTINCT q.current_version_id AS id,q.status,q.excluded_from_practice AS excluded,v.rubric,jsonb_array_length(v.answer) AS "answerCount",
     EXISTS(SELECT 1 FROM question_confirmations c WHERE c.workspace_id=q.workspace_id AND c.question_version_id=q.current_version_id) AS reviewed,
     (SELECT i.preparation_id FROM learning_generation_items i JOIN question_versions iv ON iv.id=i.question_version_id JOIN learning_preparations lp ON lp.id=i.preparation_id WHERE iv.question_id=q.id AND lp.document_version_id=$2 ORDER BY lp.round_number DESC LIMIT 1) AS preparation_id
     FROM questions q JOIN question_versions v ON v.id=q.current_version_id
     WHERE q.workspace_id=$1 AND q.status<>'archived' AND EXISTS(
      SELECT 1 FROM question_versions sv JOIN question_sources s ON s.question_version_id=sv.id
      WHERE sv.question_id=q.id AND s.document_version_id=$2)
     ORDER BY q.current_version_id`,[actor.workspaceId,p.document_version_id]),
    tx.query<{title:string;state:PreparationState;error_code:string|null;retry:number;message_code:string|null;count:string}>(p.plan_snapshot?`SELECT b.title,b.state,b.error_code,b.retry,j.progress->>'messageCode' AS message_code,
     CASE WHEN cardinality(b.original_version_ids)>0 THEN (SELECT count(DISTINCT q.id) FROM unnest(b.original_version_ids) original_id JOIN question_versions ov ON ov.id=original_id JOIN questions q ON q.id=ov.question_id AND q.status='ready' AND NOT q.excluded_from_practice)
      ELSE (SELECT count(*) FROM learning_generation_items i JOIN question_versions ov ON ov.id=i.question_version_id JOIN questions q ON q.workspace_id=i.workspace_id AND q.id=ov.question_id AND q.status='ready' AND NOT q.excluded_from_practice WHERE i.preparation_id=b.preparation_id AND i.batch_ordinal=b.ordinal) END AS count
     FROM learning_batches b LEFT JOIN jobs j ON j.id=b.job_id WHERE b.preparation_id=$1 ORDER BY b.ordinal`:originalBatchSummarySql,[p.id])]);
   const noteJob=(await tx.query<{note_delivery?:{sourceChars:number;parts:number};id:string;state:string;error?:string;error_code?:string;resume_request_id?:string;energy_need?:{work?:{source:'course'|'work'|'job';id:string}};result?:string;can_retry:boolean;unconfirmed:boolean}>(`SELECT j.id,j.state,j.error,j.error_code,j.resume_request_id,j.energy_need,j.result,j.note_delivery,${noteCanRetrySql} AS can_retry,${noteOutcomeUnconfirmedSql} AS unconfirmed FROM course_jobs j WHERE j.workspace_id=$1 AND j.learner_id=$2 AND j.kind='note' AND j.input->>'mode'='material-summary' AND j.input->>'documentVersionId'=$3 AND j.output_locale=$4 ORDER BY j.created_at DESC LIMIT 1`,[actor.workspaceId,actor.learnerId,p.document_version_id,p.output_locale??'zh-CN'])).rows[0];
   const uncertainNote=noteJob?.state==='failed'&&noteJob.unconfirmed;
   const notes=noteJob?{id:noteJob.id,state:noteJob.state,canRetry:noteJob.can_retry,...(noteJob.note_delivery?{deliveredRange:{sourceChars:noteJob.note_delivery.sourceChars,parts:noteJob.note_delivery.parts}}:{}),...(uncertainNote?{errorCode:'material_summary_uncertain'}:noteJob.error_code?{errorCode:noteJob.error_code}:{}),...(noteJob.resume_request_id?{resumeRequestId:noteJob.resume_request_id,resumeWork:noteJob.energy_need?.work??{source:'course' as const,id:noteJob.id}}:{}),...(noteJob.error?{error:noteJob.error}:{}),...(noteJob.result?{noteId:noteJob.result,href:`/courses/${actor.workspaceId}?tab=materials&view=notes&note=${noteJob.result}`}:{})}:undefined;
   const sourceError=await sourceFailure(tx,actor,p.document_version_id);
   const failedJob=p.document_status!=='ready'||isEnergyError(sourceError?.error_code)?sourceError:undefined;
   const energyPartial=!!failedJob&&['energy_insufficient','energy_confirmation_required'].includes(failedJob.error_code??'')&&Number(p.page_count)>0;
   const state=energyPartial&&!['waiting','running'].includes(p.state)?'partial':failedJob&&['waiting','running'].includes(p.state)&&!energyPartial?'failed':p.state;
   const itemRows=await tx.query<{question_version_id:string|null;chapter_index:number}>('SELECT i.question_version_id,c.chapter_index FROM learning_generation_items i JOIN document_chunks c ON c.workspace_id=i.workspace_id AND c.document_version_id=$2 AND c.chunk_key=i.chunk_id WHERE i.preparation_id=$1 ORDER BY i.ordinal',[p.id,p.document_version_id]);
   // Only jobs belonging to this preparation or its own source can describe its wait.
   const queued=['waiting','running'].includes(state)?(await tx.query<{running:boolean;capacity:boolean;since:string;job_id:string|null}>(`SELECT
    bool_or(j.state='running' AND coalesce(j.progress->>'messageCode','')<>'capacity_waiting') AS running,
    bool_or(j.progress->>'messageCode'='capacity_waiting') AS capacity,min(j.requested_at)::text AS since,
    (array_agg(j.id ORDER BY j.priority DESC,j.requested_at,j.id) FILTER(WHERE j.state='queued'))[1] AS job_id
    FROM jobs j WHERE j.workspace_id=$1 AND j.state IN ('queued','running') AND
    (j.id IN(SELECT job_id FROM learning_batches WHERE preparation_id=$2)
     OR (j.type='document.parse' AND j.resource_id=$3)
     OR (j.type='file.scan' AND j.resource_id IN(SELECT id FROM source_assets WHERE document_version_id=$3)))`,[actor.workspaceId,p.id,p.document_version_id])).rows[0]:undefined;
   const queue:QueueStatus|undefined=queued?.since&&!queued.running?{reason:queued.capacity?'capacity':'scheduled',since:queued.since,...(queued.job_id?await readLearnerQueue(tx,queued.job_id):{})}:undefined;
   const ids=questions.rows.filter(q=>q.status==='ready'&&!q.excluded).map(q=>q.id);const readable=['ready','parsing'].includes(p.document_status)&&Number(p.page_count)>0;
   const roundReady=questions.rows.filter(q=>q.status==='ready'&&q.preparation_id===p.id).length;
   const roundTarget=p.target_questions??(p.round_number&&!p.request_key?.startsWith('material-from-empty-originals:')?p.requested_count??10:p.target_count);
   const displayTarget=p.round_number?ids.length-roundReady+roundTarget:roundTarget;
   let canContinue=false;
   if(p.plan_snapshot&&!['waiting','running'].includes(p.state)){
    const used=new Set((await consumed(tx,actor,p.document_version_id)).map(i=>`${i.chunkId}:${i.angle}`));
    const chunks=(await tx.query<{chunk_key:string;text:string}>('SELECT chunk_key,text FROM document_chunks WHERE workspace_id=$1 AND document_version_id=$2 AND qvs>=0.30',[actor.workspaceId,p.document_version_id])).rows;
    canContinue=chunks.some(c=>!used.has(`${c.chunk_key}:understand`)||(/分类|区别|比较|类型|特征/.test(c.text)&&!used.has(`${c.chunk_key}:compare`))||(/条件|步骤|方法|流程|公式|如果|当/.test(c.text)&&!used.has(`${c.chunk_key}:apply`)));
   }
   const inventory:OriginalInventoryView[]=(p.original_manifest??[]).map(item=>{const q=questions.rows.find(q=>q.rubric.importKey===item.importKey);return {...item,...(q?{questionVersionId:q.id}:{}),state:item.issue||!q?'failed':q.status==='ready'?'imported':q.answerCount>0?'review':'pending'};});
   const uncertain=!['waiting','running'].includes(p.state)&&await preparationOutcomeUnknown(tx,p.id);
   const uncertainOriginal=uncertain&&(p.document_kind==='questions'||!!p.original_manifest?.length);
   const outcomeError=uncertainOriginal?'original_answers_outcome_unknown':uncertain?'question_generation_outcome_unknown':p.plan_snapshot&&['partial','failed'].includes(p.state)&&p.error_code==='insufficient_grounding'?preparationTerminal(roundReady,p.target_questions??p.target_count,itemRows.rows.length).error:p.error_code;
   const unreliableSourcePages=Array.isArray(p.plan_snapshot?.unreliableSourcePages)?p.plan_snapshot.unreliableSourcePages:[];
   const recognitionNotice=unreliableSourcePages.length?{pageCount:Math.max(p.recognition_notice?.pageCount??0,unreliableSourcePages.length),budgetLimited:p.recognition_notice?.budgetLimited??false,sourceTextUnreliable:true}:p.recognition_notice;
   return {...(p.original_recovery?.phase?{originalRecovery:p.original_recovery}:{}),generateQuestions:p.generate_questions??true,generateNotes:p.generate_notes??false,...(notes?{notes}:{}),...(recognitionNotice?{recognitionNotice}:{}),...(queue?{queue}:{}),documentKind:p.document_kind??'auto',traceId:p.document_version_id,resultRevision:publicationRevision(p.id,ids),materialGeneration:!!p.plan_snapshot||!!p.round_number,roundQuestionVersionIds:questions.rows.filter(q=>q.status==='ready'&&q.preparation_id===p.id).map(q=>q.id),canRetry:!uncertain,canContinue:canContinue&&!uncertain,isContinuation:!!p.round_number&&!p.request_key?.startsWith('material-from-empty-originals:'),roundReadyCount:roundReady,roundTargetCount:roundTarget,difficulty:p.difficulty,questionMode:p.question_mode??'objective',generationPhase:batches.rows.some(b=>b.state==='running'&&b.message_code==='question_generation_checking')?'checking':'generating',documentStatus:p.document_status,...(p.parse_coverage?{parseCoverage:{totalPages:p.parse_coverage.totalPages,skippedPages:p.parse_coverage.skippedPages,...(p.parse_coverage.visualReviewPages?{visualReviewPages:p.parse_coverage.visualReviewPages}:{}),complete:p.parse_coverage.complete}}:{}),missingCount:Math.max(0,displayTarget-ids.length),chapterCoverage:{candidate:new Set(itemRows.rows.map(i=>i.chapter_index)).size,published:new Set(itemRows.rows.filter(i=>i.question_version_id).map(i=>i.chapter_index)).size},originalInventory:inventory,verifiedCount:inventory.filter(q=>q.state==='imported').length,reviewCount:inventory.filter(q=>q.state==='review').length,id:p.id,workspaceId:p.workspace_id,documentVersionId:p.document_version_id,title:p.title,filename:p.filename,...(p.asset_id?{assetId:p.asset_id}:{}),pageCount:Number(p.page_count),state:p.round_number&&state==='failed'&&ids.length?'partial':state,targetCount:displayTarget,readyCount:ids.length,reviewedCount:questions.rows.filter(q=>q.reviewed).length,refillAttempts:p.plan_snapshot?0:Math.max(0,...batches.rows.map(b=>b.retry)),pendingCount:p.document_kind==='questions'?inventory.filter(q=>q.state==='pending').length:questions.rows.filter(q=>!q.excluded&&q.status!=='ready').length,questionVersionIds:ids,readable,...(failedJob?{failureStage:failedJob.type==='file.scan'?'scan' as const:'parse' as const}:{}),errorCode:visiblePreparationError(energyPartial?'partial':state,failedJob?.error_code,outcomeError,batches.rows.find(b=>b.error_code)?.error_code),generationIntent:isGenerationIntent(p.generation_intent)?p.generation_intent:'round',generationStrategy:resolveGenerationStrategy(p.generation_strategy),...(p.requested_count!=null?{requestedCount:p.requested_count}:{}),chapters:batches.rows.map(b=>({...b,count:Number(b.count)})),learnHref:`/learn/${p.workspace_id}?document=${p.document_version_id}${ids.length?'':'&view=source'}`};
  });
 }
 async function preparationOutcomeUnknown(tx:TenantTransaction,preparationId:string){
  const result=await tx.query<{unresolved:boolean}>('SELECT learning_preparation_outcome_unknown_v1($1) AS unresolved',[preparationId]);
  return result.rows[0]?.unresolved===true;
 }
 async function consumed(tx:TenantTransaction,actor:LearningActor,document:string){
  return (await tx.query<{chunkId:string;angle:string}>(`SELECT DISTINCT i.chunk_id AS "chunkId",i.angle FROM learning_generation_items i JOIN learning_preparations p ON p.id=i.preparation_id JOIN learning_batches b ON b.preparation_id=i.preparation_id AND b.ordinal=i.batch_ordinal LEFT JOIN jobs j ON j.id=b.job_id WHERE p.workspace_id=$1 AND p.document_version_id=$2 AND (i.question_version_id IS NOT NULL OR j.attempt>0)`,[actor.workspaceId,document])).rows;
 }
 async function continueGeneration(actor:LearningActor,document:string,options:{requestKey:string;count?:number;strategy?:unknown;difficulty?:GenerationDifficulty;questionMode?:QuestionMode}){
  await assertCapacityAvailable();
  if(options.questionMode!==undefined&&!isQuestionMode(options.questionMode))throw Error('invalid_learning_request');
  if(!options.requestKey||options.requestKey.length>200)throw Error('invalid_learning_request');
  const count=requestedCount('count',options.count??10)!;
  await runtime.withTenant(actor,async tx=>{
   await authorize(tx,actor,document);await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
   await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`learning:${actor.workspaceId}:${document}`]);
   const previous=(await tx.query<PlanRow>('SELECT * FROM learning_preparations WHERE workspace_id=$1 AND document_version_id=$2 ORDER BY round_number DESC LIMIT 1 FOR UPDATE',[actor.workspaceId,document])).rows[0];
   if(previous&&['waiting','running'].includes(previous.state))return;
   if(!previous||!previous.plan_snapshot&&previous.generate_questions!==false)throw Error('learning_material_required');
   if(await preparationOutcomeUnknown(tx,previous.id))throw Error('question_generation_outcome_unknown');
   if((await tx.query('SELECT id FROM learning_preparations WHERE workspace_id=$1 AND document_version_id=$2 AND request_key=$3',[actor.workspaceId,document,options.requestKey])).rows.length)return;
   const sources=(await tx.query<LearningSource>(sourceSql,[actor.workspaceId,document])).rows;
   const coverage=(await tx.query<{parse_coverage:unknown}>('SELECT parse_coverage FROM document_versions WHERE id=$1',[document])).rows[0]?.parse_coverage;
   const safeSources=safeQuestionSources(sources,visualReviewPageNumbers(coverage));
   const preview=buildMaterialBatches(previous.document_kind==='material'?safeSources:materialSourcesWithoutOriginalBlocks(safeSources,extractOriginals(sources)),{documentVersionId:document,customCount:count,strategy:options.strategy??previous.generation_strategy,usedItems:await consumed(tx,actor,document)});
   if(!preview.batches.length)throw Error('learning_no_more_content');
   await tx.query(`INSERT INTO learning_preparations(id,workspace_id,document_version_id,learner_id,difficulty,generation_intent,requested_count,generation_strategy,document_kind,request_key,round_number,question_mode) VALUES($1,$2,$3,$4,$5,'count',$6,$7,'material',$8,$9,$10)`,[uuidv7(),actor.workspaceId,document,actor.learnerId,options.difficulty??previous.difficulty,count,resolveGenerationStrategy(options.strategy??previous.generation_strategy),options.requestKey,(previous.round_number??0)+1,options.questionMode??previous.question_mode??'auto']);
  });return read(actor,document);
 }
 async function retry(actor:LearningActor,document:string){
  await assertCapacityAvailable();
  await runtime.withTenant(actor,async tx=>{await authorize(tx,actor,document);await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
   const rows=await tx.query<PlanRow>('SELECT * FROM learning_preparations WHERE workspace_id=$1 AND document_version_id=$2 ORDER BY round_number DESC LIMIT 1 FOR UPDATE',[actor.workspaceId,document]);const p=rows.rows[0];if(!p)throw Error('learning_not_found');
   if(await preparationOutcomeUnknown(tx,p.id))return;
   if(p.error_code==='original_questions_not_found'){
    if(p.document_kind!=='questions')return;
    const frozen=await tx.query(`SELECT 1 FROM document_versions WHERE id=$1 AND workspace_id=$2 AND status='ready'
     AND ir_object_key IS NOT NULL AND ir_sha256=ir_indexed_sha256 AND ir_indexed_at IS NOT NULL`,[document,actor.workspaceId]);
    if(!frozen.rows.length)return;
    const sources=(await tx.query<LearningSource>(sourceSql,[actor.workspaceId,document])).rows;
    // An explicit retry can recover originals after a parser correction. Empty
    // sources still stop here, without generation or another parsing request.
    if(!extractOriginals(sources).length)return;
    await tx.query("UPDATE learning_preparations SET state='waiting',error_code=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",[p.id]);
    return;
   }
   const batches=await tx.query<BatchRow>('SELECT * FROM learning_batches WHERE preparation_id=$1 ORDER BY ordinal',[p.id]);
   if(usesMaterialRetryPath(p,batches.rows)){
    if(p.document_kind!=='material')await tx.query("UPDATE learning_preparations SET document_kind='material' WHERE id=$1",[p.id]);
    for(const batch of batches.rows)if(batch.job_id&&isRetryableBatchState(batch.state)){
     if(batch.error_code==='question_generation_outcome_unknown')continue;
     const finished=(await tx.query<{state:string}>('SELECT state FROM jobs WHERE id=$1',[batch.job_id])).rows[0];
     if(['question_generation_validation_failed','invalid_output','quality_filtered'].includes(batch.error_code??'')&&!shouldRetryQualityFilteredBatch(batch)){await tx.query("UPDATE learning_batches SET state='partial',error_code='quality_filtered' WHERE preparation_id=$1 AND ordinal=$2",[p.id,batch.ordinal]);continue;}
     if(finished&&['succeeded','partially_succeeded'].includes(finished.state)){
      await tx.query("UPDATE learning_batches SET state='partial',error_code=NULL WHERE preparation_id=$1 AND ordinal=$2",[p.id,batch.ordinal]);continue;
     }
     const retried=await tx.query<{ok:boolean}>('SELECT retry_learning_job_v2($1) AS ok',[batch.job_id]);
     if(retried.rows[0]?.ok)await tx.query("UPDATE learning_batches SET state='running',retry=retry+1,error_code=NULL WHERE preparation_id=$1 AND ordinal=$2",[p.id,batch.ordinal]);
    }
    // A failed parse can be retried before it has produced a material plan.
    // Keep that preparation eligible for initialize after the parse settles.
    const nextState=!p.plan_snapshot&&!batches.rows.length?'waiting':'running';
    await tx.query("UPDATE learning_preparations SET state=$2,error_code=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",[p.id,nextState]);
    return;
   }
   await tx.query("UPDATE learning_preparations SET original_repair_requested=true,original_recovery='{}'::jsonb,state='waiting',error_code=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",[p.id]);
  });return read(actor,document);
 }
 async function publish(actor:LearningActor,id:string,reason:'validated_generation'|'source_import'='validated_generation'){
  const q=await reader.getQuestionVersion(actor,{questionVersionId:id});
  if(originalStructureIssue(q.rubric))return false;
  if(q.status==='ready'&&q.rubric&&typeof q.rubric==='object'&&'answerOrigin' in q.rubric&&q.rubric.answerOrigin==='ai_solved')return true;
  if(['fill_blank','short_answer'].includes(q.type))return runtime.withTenant(actor,async tx=>(await tx.query<{ok:boolean}>("SELECT publish_learning_question_v1($1,'source_import') AS ok",[id])).rows[0]?.ok===true);
  const sources=await reader.getQuestionSources(actor,{questionVersionId:id});
  const valid=validateGroundedQuestionDraft({type:q.type,stem:q.stem,options:q.options,answer:q.answer,rubric:q.rubric,difficulty:q.difficulty,cognitive_level:q.cognitiveLevel,confidence:q.confidence,...(q.explanation?{explanation:q.explanation}:{}),sources:sources.map(s=>({document_version_id:s.documentVersionId,page_id:s.pageId,block_id:s.blockId,bbox:s.bbox,...(s.sourceRepresentation ? {source_representation:s.sourceRepresentation} : {}),source_quote:s.sourceQuote,source_hash:s.sourceHash,relation:s.relation}))});
  if(!valid.ok)return false;
  return runtime.withTenant(actor,async tx=>(await tx.query<{ok:boolean}>('SELECT publish_learning_question_v1($1,$2) AS ok',[id,reason])).rows[0]?.ok===true);
 }
 const sourceSql=`SELECT b.document_version_id AS "documentVersionId",b.page_id AS "pageId",b.id AS "blockId",b.bbox,b.image_object_key AS "imageObjectKey",b.block_type AS "blockType",b.heading_level AS "headingLevel",b.confidence,b.markdown,b.reading_order AS "readingOrder",b.formula_latex AS "formulaLatex",b.source_start_ms AS "sourceStartMs",b.source_end_ms AS "sourceEndMs",b.source_hash AS "sourceHash",coalesce(nullif(b.text,''),b.markdown,'') AS "sourceQuote",pg.page_number AS "pageNumber" FROM blocks b JOIN pages pg ON pg.id=b.page_id WHERE b.workspace_id=$1 AND b.document_version_id=$2 AND b.deleted_at IS NULL ORDER BY pg.page_number,b.reading_order,b.id`;
 async function extendIfReady(p:PlanRow){
  const actor={workspaceId:p.workspace_id,learnerId:p.learner_id};
  await runtime.withTenant(actor,async tx=>{
   const doc=(await tx.query<{status:string;parse_coverage:unknown}>("SELECT status,parse_coverage FROM document_versions WHERE id=$1",[p.document_version_id])).rows[0];
   // 边解析边扩展：parsing 状态下也允许派出后续批次（下方按新鲜内容量门控），
   // 长文档不再「全部解析完才出剩下的题」；failed 等其它状态不扩展。
   if(!doc||doc.status!=='ready')return;
   const locked=await tx.query<PlanRow>('SELECT * FROM learning_preparations WHERE id=$1 FOR UPDATE',[p.id]);
   const current=locked.rows[0];if(!current||current.state==='waiting'||current.state==='failed'||current.state==='paused')return;
   const sources=(await tx.query<LearningSource>(sourceSql,[actor.workspaceId,p.document_version_id])).rows;
   const existing=await tx.query<BatchRow>('SELECT * FROM learning_batches WHERE preparation_id=$1 ORDER BY ordinal',[p.id]);
   const originals=protectOriginalVisuals(extractOriginals(sources),sources,visualReviewPageNumbers(doc.parse_coverage));
   if(usesOriginalQuestionPath(current.document_kind,originals.length||current.original_manifest?.length||0)){
    const inventory=originalInventory(sources,originals);
    await tx.query("UPDATE learning_preparations SET original_manifest=$2::jsonb WHERE id=$1",[p.id,JSON.stringify(inventory)]);
    const {missing,readyCount}=await upsertOriginalQuestions(tx,actor,p.document_version_id,originals);
    const batched=new Set(existing.rows.flatMap(b=>b.original_version_ids??[]));
    // 原题路径同样受硬上限控制：文档里识别出多少原题 + 用户指定题量 → 补齐时都不得越过。
    const intent=current.document_kind==='questions'?'coverage':isGenerationIntent(current.generation_intent)?current.generation_intent:'round';
    const requested=requestedCount(intent,current.requested_count??undefined);
    const answerCap=requested??originals.length;
    const work=planRemainingOriginalAnswerWork(missing.slice(0,Math.max(0,answerCap-readyCount)),readyCount,{intent,count:requested,lengths:await originalAnswerLengths(tx,missing)},batched);
    let ordinal=existing.rows.reduce((n,b)=>Math.max(n,b.ordinal),-1)+1;let answered=existing.rows.reduce((n,b)=>n+(b.original_version_ids?.length??0),0);
    for(const ids of work.batches){const from=answered+1;answered+=ids.length;await tx.query(`INSERT INTO learning_batches(preparation_id,workspace_id,ordinal,title,requested_count,sources,original_version_ids) VALUES($1,$2,$3,$4,$5,'[]',$6::uuid[]) ON CONFLICT DO NOTHING`,[p.id,actor.workspaceId,ordinal,`原题答案 ${from}–${answered}`,ids.length,ids]);ordinal+=1;}
    // 原题目标是「本轮计划题量」，不能每 tick 把 targetCount 累加，否则 coverage 会把完成条件抬到几千。
    await tx.query("UPDATE learning_preparations SET target_count=$2,state='running',updated_at=now() WHERE id=$1",[p.id,Math.max(current.target_count,work.targetCount,intent==='coverage'?inventory.length:0)]);
    return;
   }
   // 资料出题与解析解耦（设计总则 1）：material 批次在 initialize（文档 ready 后）一次性排定，
   // 这里不再按解析进度滚动扩展。仅原题路径需要增量补齐（上方分支已处理并 return）。
  });
 }
 async function initialize(p:PlanRow){
  if(p.original_repair_requested){
   if(!options.recoverOriginalVisuals)return;
   const actor={workspaceId:p.workspace_id,learnerId:p.learner_id};
   const visuals=await options.recoverOriginalVisuals(runtime,actor,p.document_version_id,AbortSignal.timeout(120000));
   await runtime.withTenant(actor,async tx=>{
    const locked=(await tx.query<PlanRow>('SELECT * FROM learning_preparations WHERE id=$1 FOR UPDATE',[p.id])).rows[0];
    if(!locked?.original_repair_requested||locked.state!=='waiting')return;
   const repaired=await repairOriginalImports(tx,p,actor.learnerId,visuals);
   await tx.query(`UPDATE learning_batches b SET retained_version_ids=ARRAY(SELECT DISTINCT v FROM unnest(b.retained_version_ids || ARRAY(SELECT v.id FROM question_versions v JOIN ai_generations g ON g.id=v.ai_generation_id JOIN questions q ON q.current_version_id=v.id AND q.status='ready' WHERE g.job_id=b.job_id)) v),state='waiting',retry=retry+1,job_id=NULL,error_code=NULL,generation_id=NULL,generated_result=NULL WHERE preparation_id=$1 AND state IN ('failed','paused','partial','complete') AND EXISTS(SELECT 1 FROM question_versions ov JOIN questions oq ON oq.current_version_id=ov.id AND oq.status<>'archived' WHERE ov.id=ANY(b.original_version_ids) AND jsonb_array_length(ov.answer)=0 AND coalesce(ov.rubric->>'originalValidationIssue','')='')`,[p.id]);
   if(!repaired){await tx.query("UPDATE learning_preparations SET original_repair_requested=false,state='failed',error_code='original_questions_not_found' WHERE id=$1",[p.id]);return;}
   {const state=repaired.missingCount?'running':repaired.readyCount>=repaired.targetCount?'complete':'partial';await tx.query("UPDATE learning_preparations SET state=$2,error_code=$3,original_repair_requested=false,updated_at=now() WHERE id=$1",[p.id,state,state==='partial'?'original_structure_review_required':null]);}
   });return;
  }

  const actor={workspaceId:p.workspace_id,learnerId:p.learner_id};
  if(p.document_kind==='questions'&&!options.recoverOriginalVisuals)return;
  const initialVisuals=p.document_kind==='questions'?await options.recoverOriginalVisuals!(runtime,actor,p.document_version_id,AbortSignal.timeout(120000)):undefined;
  await runtime.withTenant(actor,async tx=>{
   await authorize(tx,actor,p.document_version_id);await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
   const locked=await tx.query<PlanRow>('SELECT * FROM learning_preparations WHERE id=$1 FOR UPDATE',[p.id]);if(locked.rows[0]?.state!=='waiting')return;
   const doc=(await tx.query<{status:string;pages:string;ir_sha256:string|null;content_hash:string;parse_coverage:unknown}>("SELECT dv.status,dv.ir_sha256,dv.content_hash,dv.parse_coverage,(SELECT count(*) FROM pages pg WHERE pg.document_version_id=dv.id) AS pages FROM document_versions dv WHERE dv.id=$1",[p.document_version_id])).rows[0];
   if(doc?.status==='failed'){
    const recovering=await tx.query("SELECT 1 FROM jobs WHERE workspace_id=$1 AND resource_id=$2 AND type='document.parse' AND state IN ('queued','running','cancel_requested') LIMIT 1",[p.workspace_id,p.document_version_id]);
    if(recovering.rows.length)return;
   }
   if(!doc||doc.status==='failed'){await tx.query("UPDATE learning_preparations SET state='failed',error_code='document_unreadable',updated_at=now() WHERE id=$1",[p.id]);return;}
   if(doc.status!=='ready'){
    const failed=await sourceFailure(tx,actor,p.document_version_id);
    if(failed)await tx.query("UPDATE learning_preparations SET state='failed',error_code=$2,updated_at=now() WHERE id=$1",[p.id,failed.error_code??'document_unreadable']);
    return;
   }
   if(!documentHasLearnablePages(doc.status,Number(doc.pages))){await tx.query("UPDATE learning_preparations SET state='failed',error_code=$2 WHERE id=$1",[p.id,locked.rows[0].document_kind==='questions'?'original_questions_not_found':'insufficient_grounding']);return;}
   if(locked.rows[0].generate_questions===false){
    const note=(await tx.query<{state:string}>(`SELECT state FROM course_jobs WHERE workspace_id=$1 AND learner_id=$2 AND request_key=$3`,[actor.workspaceId,actor.learnerId,materialSummaryKey(p.document_version_id,isLocale(p.output_locale)?p.output_locale:'zh-CN')])).rows[0];
    const state=note?.state==='complete'?'complete':['failed','cancelled'].includes(note?.state??'')?'failed':'waiting';
    await tx.query("UPDATE learning_preparations SET state=$2,target_count=0,error_code=NULL,updated_at=now() WHERE id=$1",[p.id,state]);return;
   }
   const partial=doc.status!=='ready';
   const rows=await tx.query<LearningSource>(sourceSql,[actor.workspaceId,p.document_version_id]);
   const sources=rows.rows;const unsafePages=visualReviewPageNumbers(doc.parse_coverage);const originals=protectOriginalVisuals(extractOriginals(sources,initialVisuals),sources,unsafePages);const inventory=originalInventory(sources,originals);
   const materialSources=materialSourcesWithoutOriginalBlocks(sources,originals);
   const kind=classifyParsedContent(sources.filter(s=>!isImageEvidence(s)).map(s=>s.sourceQuote),originals.length,locked.rows[0].document_kind,materialSources.filter(s=>!isImageEvidence(s)).map(s=>s.sourceQuote),sources.some(isImageEvidence));
   if(kind==='uncertain'||kind==='empty'||kind==='questions'&&!originals.length){
    await tx.query('UPDATE learning_preparations SET state=$2,error_code=$3,updated_at=now() WHERE id=$1',[p.id,kind==='uncertain'?'paused':'failed',kind==='uncertain'?'document_kind_uncertain':kind==='questions'?'original_questions_not_found':'insufficient_grounding']);return;
   }
   const intent=kind==='questions'?'coverage':isGenerationIntent(locked.rows[0].generation_intent)?locked.rows[0].generation_intent:'round';
   let originalTarget=0;let batchOrdinal=0;
   if((kind==='questions'||kind==='hybrid')&&originals.length){
    await tx.query("UPDATE learning_preparations SET original_manifest=$2::jsonb WHERE id=$1",[p.id,JSON.stringify(inventory)]);
    const {missing,readyCount}=await upsertOriginalQuestions(tx,actor,p.document_version_id,originals);
    const work=planOriginalAnswerWork(missing,readyCount,{intent,count:locked.rows[0].requested_count??undefined,lengths:await originalAnswerLengths(tx,missing)});
    originalTarget=Math.max(work.targetCount,intent==='coverage'?inventory.length:0);
    let answered=0;
    for(const [i,ids] of work.batches.entries()){
     const from=answered+1;answered+=ids.length;
     await tx.query(`INSERT INTO learning_batches(preparation_id,workspace_id,ordinal,title,requested_count,sources,original_version_ids) VALUES($1,$2,$3,$4,$5,'[]',$6::uuid[]) ON CONFLICT DO NOTHING`,[p.id,actor.workspaceId,i,`原题答案 ${from}–${answered}`,ids.length,ids]);
    }
    batchOrdinal=work.batches.length;
    if(kind==='questions'){
     const complete=originals.every(q=>q.eligible)&&inventory.every(q=>!q.issue);
     const recoveryPending=!!options.recoverOriginals&&inventory.some(item=>item.issue);
     const state=work.batches.length||partial||recoveryPending?'running':complete?'complete':'partial';
     await tx.query("UPDATE learning_preparations SET state=$2,target_count=$3,error_code=$4,updated_at=now() WHERE id=$1",[p.id,state,originalTarget,state==='partial'?'original_structure_review_required':null]);return;
    }
   }
   // 资料出题（设计 §4–§8）：仅在文档 ready 后，用引擎一次性完成 Chunk→QVS→题量→调度→8/批。
   // 解析与出题解耦（总则 1）：partial（仍在解析）阶段不排 material 批次，等 ready 后 initialize 再跑。
   if(partial)return;
   const requestedTotal=requestedCount(intent,locked.rows[0].requested_count??undefined);
   const customCount=kind==='hybrid'&&requestedTotal!==undefined?Math.max(0,requestedTotal-originalTarget):requestedTotal;
   const seed=parseInt(p.id.replace(/-/g,'').slice(-8),16)||0;
   let plan=customCount===0?buildMaterialBatches([],{documentVersionId:p.document_version_id,seed}):await buildFundedMaterialBatches(tx,p.id,safeQuestionSources(kind==='hybrid'?materialSources:sources,unsafePages),{documentVersionId:p.document_version_id,strategy:locked.rows[0].generation_strategy,usedItems:await consumed(tx,actor,p.document_version_id),...(customCount!==undefined?{customCount}:{}),seed});
   if(kind==='material')plan=addImageFallback(plan,sources,customCount,await consumed(tx,actor,p.document_version_id));
   if(plan.scoredChunks.length)await tx.query('SELECT store_document_chunks_v1($1,$2::jsonb)',[p.document_version_id,JSON.stringify(toChunkRecords(plan.scoredChunks))]);
   const unreliableSourcePages=[...new Set(sources.filter(source=>hasDuplicatedGlyphs(source.sourceQuote)).map(source=>source.pageNumber))].sort((a,b)=>a-b);
   const allBatches=[...plan.batches,...plan.reserveBatches];
   const questionTypes=allBatches.length?(await ownedClassCheckQuestionTypes(tx,actor,p.id)??(locked.rows[0].question_mode?questionTypesForMode(locked.rows[0].question_mode):undefined)):undefined;
   if(questionTypes)for(const batch of allBatches)for(const source of batch.sources)if(source.generationItems)source.generationItems=source.generationItems.map(item=>({...item,questionTypes}));
   for(const batch of allBatches)await tx.query(`INSERT INTO learning_batches(preparation_id,workspace_id,ordinal,title,requested_count,sources) VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT DO NOTHING`,[p.id,actor.workspaceId,batchOrdinal+batch.ordinal,batch.title,batch.count,JSON.stringify(batch.sources)]);
   let itemOrdinal=0;
   for(const batch of allBatches){
    const items=[...new Map(batch.sources.flatMap(s=>s.generationItems??[]).map(t=>[t.id,t])).values()].sort((a,b)=>a.ordinal-b.ordinal);
    for(const item of items)await tx.query('INSERT INTO learning_generation_items(workspace_id,preparation_id,item_id,chunk_id,angle,ordinal,batch_ordinal) VALUES($1,$2,$3,$4,$5,$6,$7)',[actor.workspaceId,p.id,item.id,item.chunkId,item.angle,itemOrdinal++,batchOrdinal+batch.ordinal]);
   }
   if(allBatches.length||unreliableSourcePages.length)await tx.query('UPDATE learning_preparations SET plan_snapshot=$2::jsonb WHERE id=$1',[p.id,JSON.stringify({version:3,mode:kind,...(unreliableSourcePages.length?{unreliableSourcePages}:{}),...(questionTypes?{question_types:questionTypes}:{}),irRevision:doc.ir_sha256??doc.content_hash,seed:plan.seed,qvsVersion:plan.qvsVersion,documentVersionId:p.document_version_id,target:plan.targetQuestions,originalTarget,maxAttempts:plan.maxAttempts,maxTokens:Math.max(400000,plan.maxAttempts*16000),maxCostFen:200,candidateChunks:plan.candidateChunks,batches:allBatches.map(b=>({ordinal:batchOrdinal+b.ordinal,itemIds:[...new Set(b.sources.flatMap(s=>(s.generationItems??[]).map(t=>t.id)))]}))})]);
   const totalCount=allBatches.reduce((n,b)=>n+b.count,0);
   const effectiveCharacters=plan.scoredChunks.reduce((n,c)=>n+c.effectiveCharacters,0);
   const hasOriginalWork=batchOrdinal>0||originalTarget>0;
   await tx.query("UPDATE learning_preparations SET state=$2,target_count=$3,effective_characters=$4,error_code=$5,generation_strategy=$6,target_questions=$7,ecu=$8,candidate_chunk_count=$9,qvs_version=$10,updated_at=now() WHERE id=$1",[p.id,plan.batches.length||batchOrdinal?'running':hasOriginalWork?'complete':'failed',originalTarget+totalCount,effectiveCharacters,plan.batches.length||hasOriginalWork?null:'insufficient_grounding',plan.strategy,originalTarget+plan.targetQuestions,Math.round(plan.ecu),plan.candidateChunks,plan.qvsVersion]);
  });
 }
 async function advanceInLanguage(p:PlanRow,dispatcher:Pick<JobDispatcher,'dispatch'>){
  const dispatch=(job:Parameters<JobDispatcher['dispatch']>[0])=>withLatencyTrace({traceId:p.document_version_id,preparationId:p.id,jobId:job.id},()=>measureLatency('generation.enqueue',()=>dispatcher.dispatch(job)));
  const actor={workspaceId:p.workspace_id,learnerId:p.learner_id};
  if(p.state==='waiting')await initialize(p);
  p=(await measureLatency('preparation.load',()=>runtime.withTenant(actor,tx=>tx.query<PlanRow>('SELECT * FROM learning_preparations WHERE id=$1',[p.id])))).rows[0];
  if(!p)return;
  // Web polling also advances preparations, but only the worker owns OCR recovery.
  // Leave its lease and partial results intact until that recovery has settled.
  if(p.document_kind==='questions'&&!options.recoverOriginals&&p.original_recovery?.phase!=='complete'
   &&(p.original_recovery?.phase==='recognizing'||p.original_manifest?.some(item=>item.issue)))return;
  if(options.recoverOriginals&&await options.recoverOriginals(p,dispatcher))return;
  p=(await runtime.withTenant(actor,tx=>tx.query<PlanRow>('SELECT * FROM learning_preparations WHERE id=$1',[p.id]))).rows[0];
  if(!p||p.state!=='running')return;
  if(needsOriginalExtension(p))await extendIfReady(p);
  const batches=(await measureLatency('preparation.batches',()=>runtime.withTenant(actor,tx=>tx.query<BatchRow>('SELECT * FROM learning_batches WHERE preparation_id=$1 ORDER BY ordinal',[p.id])))).rows;
  const running=batches.find(b=>b.state==='running');
  if(running?.job_id){
   const job=(await measureLatency('preparation.job_status',()=>runtime.withTenant(actor,tx=>tx.query<Record<string,unknown>&{state:string;error_code:string|null;checkpoint?:Record<string,unknown>}>('SELECT * FROM jobs WHERE id=$1',[running.job_id])))).rows[0];
   if(job?.state==='queued'&&p.plan_snapshot&&!running.original_version_ids?.length){
    await dispatch(envelopeFromRaw(job));
   }
   const outcome=batchOutcome(job?{...job,error_code:job.error_code??undefined}:undefined,!!p.plan_snapshot&&!running.original_version_ids?.length);
   if(outcome.state==='running')return;
   await runtime.withTenant(actor,async tx=>{
    await tx.query('UPDATE learning_batches SET state=$3,error_code=$4 WHERE preparation_id=$1 AND ordinal=$2',[p.id,running.ordinal,outcome.state,outcome.error??null]);
    if(outcome.state==='paused'){
     const count=Number((await tx.query<{n:string}>('SELECT count(*) AS n FROM learning_generation_items WHERE preparation_id=$1 AND question_version_id IS NOT NULL',[p.id])).rows[0]?.n??0);
     await tx.query('UPDATE learning_preparations SET state=$2,error_code=$3 WHERE id=$1',[p.id,p.plan_snapshot?(count?'partial':'failed'):'paused',outcome.error??'budget_exceeded']);
    }
   });
   // Keep the lease while advancing a settled material batch. A paused task must
   // stop here, and the experiment switch preserves the comparison path.
   if(outcome.state==='paused'||!p.plan_snapshot||process.env.SUSHUA_PREPARATION_INLINE_ADVANCE!=='enabled'||process.env.SUSHUA_LATENCY_MODE==='baseline')return;
   running.state=outcome.state;
   running.error_code=outcome.error??null;
  }
  const ready=await runtime.withTenant(actor,async tx=>p.plan_snapshot?Number((await tx.query<{n:string}>(readyQuestionCountSql,[p.id,actor.workspaceId,p.document_version_id])).rows[0]?.n??0):Number((await tx.query<{n:string}>(`SELECT count(DISTINCT q.id) AS n FROM questions q JOIN question_sources s ON s.question_version_id=q.current_version_id WHERE q.workspace_id=$1 AND s.document_version_id=$2 AND q.status='ready' AND NOT q.excluded_from_practice`,[actor.workspaceId,p.document_version_id])).rows[0]?.n??0));
  const target=p.target_questions??p.target_count;
  const imageMinimum=Math.min(3,p.requested_count??3);
  const refill=batches.find(batch=>batch.state==='partial');
  // A settled, incomplete OCR batch can use the already-frozen image before
  // spending additional rounds on the same text. Its refill remains available.
  const imageFallback=refill&&!isImageBatch(refill)&&ready<target&&ready<imageMinimum
   ?batches.find(batch=>batch.state==='waiting'&&isImageBatch(batch)):undefined;
  if(refill&&!imageFallback){
   const completed=await runtime.withTenant(actor,async tx=>{
    const items=await tx.query<{item_id:string;question_version_id:string}>('SELECT item_id,question_version_id FROM learning_generation_items WHERE preparation_id=$1 AND batch_ordinal=$2 AND question_version_id IS NOT NULL',[p.id,refill.ordinal]);
    return {itemIds:new Set(items.rows.map(item=>item.item_id)),accepted:new Set([...(refill.retained_version_ids??[]),...items.rows.map(item=>item.question_version_id)]).size};
   });
   const decision=refillDecision(refill.requested_count,completed.accepted,refill.retry,refill.error_code);
   if(decision.state==='waiting'){
    await runtime.withTenant(actor,tx=>tx.query("UPDATE learning_batches SET state='waiting',retry=retry+1,job_id=NULL,error_code=NULL,generation_id=NULL,generated_result=NULL WHERE preparation_id=$1 AND ordinal=$2",[p.id,refill.ordinal]));
    return;
   }
  }
  const next=ready<target?imageFallback??batches.find(b=>b.state==='waiting'&&(!isImageBatch(b)||ready<imageMinimum)):undefined;
  if(next){
   const status=(await runtime.withTenant(actor,tx=>tx.query<{status:string}>('SELECT status FROM document_versions WHERE id=$1',[p.document_version_id]))).rows[0]?.status;
   if(status!=='ready')return;
   if(next.original_version_ids?.length){
    const scheduled=await jobs.submit(actor,{type:'question.answer',resourceId:p.document_version_id,idempotencyKey:`original:${p.id}:${next.ordinal}:${next.retry}`,priority:0,budget:{},maxAttempts:1});
    await runtime.withTenant(actor,tx=>tx.query('INSERT INTO original_answer_requests(job_id,workspace_id,question_version_ids) VALUES($1,$2,$3::uuid[]) ON CONFLICT DO NOTHING',[scheduled.envelope.id,actor.workspaceId,next.original_version_ids]));
    await runtime.withTenant(actor,tx=>tx.query("UPDATE learning_batches SET state='running',job_id=$3 WHERE preparation_id=$1 AND ordinal=$2",[p.id,next.ordinal,scheduled.envelope.id]));await dispatch(scheduled.envelope);return;
   }
   let sourceSelection=next.sources,requestedCount=next.requested_count;
   if(p.plan_snapshot){
    const completed=await runtime.withTenant(actor,async tx=>{
     const rows=await tx.query<{item_id:string;question_version_id:string}>('SELECT item_id,question_version_id FROM learning_generation_items WHERE preparation_id=$1 AND batch_ordinal=$2 AND question_version_id IS NOT NULL',[p.id,next.ordinal]);
     return {itemIds:new Set(rows.rows.map(item=>item.item_id)),accepted:new Set([...(next.retained_version_ids??[]),...rows.rows.map(item=>item.question_version_id)]).size};
    });
    sourceSelection=remainingGenerationSources(next.sources,completed.itemIds);
    const available=new Set(sourceSelection.flatMap(source=>source.generationItems?.map(item=>item.id)??[])).size;
    requestedCount=Math.min(Math.max(0,next.requested_count-completed.accepted),available,...(isImageBatch(next)?[Math.max(0,imageMinimum-ready)]:[]));
    if(!requestedCount){
     await runtime.withTenant(actor,tx=>tx.query("UPDATE learning_batches SET state='complete',error_code=NULL WHERE preparation_id=$1 AND ordinal=$2",[p.id,next.ordinal]));
     return;
    }
    const usedAttempts=Number((await runtime.withTenant(actor,tx=>tx.query<{n:string}>(`SELECT coalesce(sum(requested_count),0)::text AS n FROM (
     SELECT DISTINCT q.job_id,q.requested_count
     FROM question_generation_requests q JOIN learning_batch_jobs h ON h.job_id=q.job_id
     WHERE h.preparation_id=$1 AND EXISTS(SELECT 1 FROM ai_budget_reservations r WHERE r.job_id=q.job_id AND r.task_type='question.generate' AND r.state<>'released')
    ) attempted`,[p.id]))).rows[0]?.n??0);
    requestedCount=capRequestedCountToAttemptBudget(requestedCount,Number(p.plan_snapshot.maxAttempts),usedAttempts);
    if(!requestedCount){
     await runtime.withTenant(actor,tx=>tx.query("UPDATE learning_batches SET state='partial',retry=greatest(retry,2),error_code='quality_filtered' WHERE preparation_id=$1 AND ordinal=$2",[p.id,next.ordinal]));
     return;
    }
    sourceSelection=limitGenerationSources(sourceSelection,requestedCount);
   }
   const refillKey=next.retry?`learning:${p.id}:${next.ordinal}:${next.retry}`:`learning:${p.id}:${next.ordinal}`;
   const {job}=await requests.schedule(actor,{documentVersionId:p.document_version_id,maxSourceCharacters:16000,requestedCount,difficulty:p.difficulty,idempotencyKey:refillKey,sourceSelection,budget:{maxTokens:Number(p.plan_snapshot?.maxTokens??192000),maxCostFen:Number(p.plan_snapshot?.maxCostFen??200)}});
   await runtime.withTenant(actor,tx=>tx.query("UPDATE learning_batches SET state='running',job_id=$3 WHERE preparation_id=$1 AND ordinal=$2",[p.id,next.ordinal,job.id]));await dispatch(job);return;
  }
  const capacity=p.plan_snapshot?await runtime.withTenant(actor,async tx=>Number((await tx.query<{n:string}>('SELECT count(*) AS n FROM learning_generation_items WHERE preparation_id=$1',[p.id])).rows[0]?.n??0)+Number(p.plan_snapshot?.originalTarget??0)):0;
  const originalIssue=!p.plan_snapshot&&p.original_manifest?.some(item=>item.issue)?'original_structure_review_required':undefined;
  const terminal=preparationTerminal(ready,target,capacity,originalIssue??batches.find(b=>b.error_code)?.error_code,!!p.plan_snapshot);
  await runtime.withTenant(actor,async tx=>{
   await tx.query('UPDATE learning_preparations SET state=$2,error_code=$3,updated_at=now() WHERE id=$1',[p.id,terminal.state,terminal.error]);
   if(terminal.state==='complete')await tx.query("UPDATE learning_batches SET state='complete' WHERE preparation_id=$1 AND state='waiting'",[p.id]);
  });
 }
 function advance(p:PlanRow,dispatcher:Pick<JobDispatcher,'dispatch'>){return withGenerationLocale(p.output_locale,()=>advanceInLanguage(p,dispatcher));}
 async function tick(dispatcher:Pick<JobDispatcher,'dispatch'>){
  const claims=await runtime.withTenant({learnerId:uuidv7()},tx=>tx.query<PlanRow>('SELECT p.*,p.lease_until::text AS lease_token FROM claim_learning_preparations_v1(4) p'));
  for(const p of claims.rows){const actor={workspaceId:p.workspace_id,learnerId:p.learner_id};try{await withLatencyTrace({traceId:p.document_version_id,preparationId:p.id},()=>measureLatency('preparation.advance',()=>advance(p,dispatcher)));}catch(cause){
   console.error(JSON.stringify(preparationFailureEvent(cause,p)));
   const code=cause instanceof Error?cause.message:'';
   await runtime.withTenant(actor,async tx=>{
    const row=(await tx.query<{plan_snapshot:unknown;n:string}>('SELECT p.plan_snapshot,(SELECT count(*) FROM learning_generation_items i WHERE i.preparation_id=p.id AND i.question_version_id IS NOT NULL) AS n FROM learning_preparations p WHERE p.id=$1',[p.id])).rows[0];
    const reason=/consent/.test(code)?'ai_consent_required':/budget/.test(code)?'budget_exceeded':'processing_unavailable';
    await tx.query('UPDATE learning_preparations SET state=$2,error_code=$3,updated_at=now() WHERE id=$1',[p.id,row?.plan_snapshot?(Number(row.n)>0?'partial':'failed'):'paused',reason]);
   });
  }finally{await runtime.withTenant(actor,tx=>process.env.SUSHUA_LATENCY_MODE==='baseline'?tx.query("UPDATE learning_preparations SET lease_until=now()+interval '2 seconds',updated_at=now() WHERE id=$1 AND lease_until=$2::timestamptz",[p.id,p.lease_token]):tx.query("UPDATE learning_preparations SET lease_until=NULL,updated_at=now() WHERE id=$1 AND lease_until=$2::timestamptz",[p.id,p.lease_token]));}}
 }
 return {ensure,read,retry,tick,publish,continueGeneration,useMaterial};
}
