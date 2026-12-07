import {createHash} from 'node:crypto';
import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {SourceObjectReader} from '../security/file-scan-handler';
import type {JobDispatcher} from '../jobs/job-dispatcher';
import {envelopeFromRaw} from '../jobs/job-module';
import {readOcrObject} from '../documents/enhanced-ocr/object';
import {hasDegenerateOcrSpacing} from '../documents/enhanced-ocr/quality';
import type {DocumentIrDocument} from '../documents/document-ir';
import type {createEnhancedOcrService} from '../documents/enhanced-ocr/service';
import {recoverOriginalVisuals} from './original-visual-recovery';
import {repairOriginalImports} from './repair-originals';
import type {OriginalRecognition} from './original-recognition';
export type OriginalRecoveryProgress={phase:'recognizing'|'complete';pages:number[];errors?:string[]};
type Plan={id:string;workspace_id:string;learner_id:string;document_version_id:string;document_kind?:string;original_manifest?:Array<{issue?:string|null}>;original_recovery?:OriginalRecoveryProgress};
type PageResult={page_number:number;review:{state:string;result:{irObjectKey:string;irSha256:string}|null}};
const pending=new Set(['queued','running','cancel_requested','submitting','submitted','reserved']);
/** One bounded recovery round per preparation. Existing OCR jobs/receipts are
 * reused, never resubmitted after an unknown outcome. No HTTP or user cookies. */
export function createOriginalRecovery(input:{database:PostgresRuntime;reader:SourceObjectReader;enhanced?:ReturnType<typeof createEnhancedOcrService>}){
 return async function recover(plan:Plan,dispatcher:Pick<JobDispatcher,'dispatch'>):Promise<boolean>{
  if(plan.document_kind!=='questions'||plan.original_recovery?.phase==='complete'||!plan.original_manifest?.some(item=>item.issue))return false;
  const actor={workspaceId:plan.workspace_id,learnerId:plan.learner_id};
  const db=<T extends import('pg').QueryResultRow>(sql:string,values:unknown[])=>input.database.withTenant(actor,tx=>tx.query<T>(sql,values));
  const finish=async(errors:string[])=>{await db("UPDATE learning_preparations SET original_recovery=coalesce(original_recovery,'{}')||$2::jsonb WHERE id=$1",[plan.id,JSON.stringify({phase:'complete',pages:[],errors})]);};
  const policy=await input.enhanced?.policy();
  if(!policy?.enabled||!policy.autoEnabled){await finish(['enhanced_ocr_disabled']);return false;}
  let progress=plan.original_recovery;
  if(!progress?.phase){
   // Only pages supporting affected stems; answer-key pages are not a reason
   // to buy another OCR pass. The provider ledger also enforces the 80-page cap.
   const selected=await db<{page_number:number}>(`SELECT DISTINCT pg.page_number FROM learning_preparations p
    CROSS JOIN LATERAL jsonb_array_elements(p.original_manifest) item
    JOIN question_versions v ON v.workspace_id=p.workspace_id AND v.rubric->>'importKey'=item->>'importKey'
    JOIN questions q ON q.current_version_id=v.id
    JOIN question_sources s ON s.question_version_id=v.id AND s.document_version_id=p.document_version_id AND s.relation='supports_stem'
    JOIN pages pg ON pg.id=s.page_id
    WHERE p.id=$1 AND item->>'issue' IS NOT NULL ORDER BY pg.page_number LIMIT $2`,[plan.id,Math.min(80,policy.maxDocumentPages)]);
   progress={phase:'recognizing',pages:selected.rows.map(row=>row.page_number),errors:[]};
   await db("UPDATE learning_preparations SET original_recovery=$2::jsonb,state='running',error_code=NULL WHERE id=$1 AND original_recovery='{}'::jsonb",[plan.id,JSON.stringify(progress)]);
  }
  const rows=await db<PageResult>(`SELECT pg.page_number,read_document_ocr_review_v1($1,pg.page_number) AS review FROM pages pg
   WHERE pg.document_version_id=$1 AND pg.page_number=ANY($2::integer[]) ORDER BY pg.page_number`,[plan.document_version_id,progress.pages]);
  const errors=[...(progress.errors??[])];let waiting=false;
  const records:OriginalRecognition[]=[];
  for(const row of rows.rows){
   const {state,result}=row.review;
   if(state==='settled'&&result){
    try{
     const bytes=await readOcrObject(input.reader,result.irObjectKey,AbortSignal.timeout(20000),16*1024*1024);
     if(createHash('sha256').update(bytes).digest('hex')!==result.irSha256)throw Error('recognition_hash_mismatch');
     const ir=JSON.parse(bytes.toString()) as DocumentIrDocument;
     const text=ir.document.pages.flatMap(page=>page.blocks.map(block=>block.markdown??block.text??'')).join('\n\n');
     if(hasDegenerateOcrSpacing(text)||!text.trim())throw Error('recognition_unreliable');
     records.push({pageNumber:row.page_number,text,irSha256:result.irSha256});
    }catch{errors.push(`page_${row.page_number}_unreliable`);}
    continue;
   }
   if(pending.has(state)){waiting=true;continue;}
   if(state!=='none'||errors.includes(`page_${row.page_number}_unavailable`))continue;
   try{
    const result=await db<{data:Parameters<typeof envelopeFromRaw>[0]}>('SELECT request_document_ocr_review_v1($1,$2,$3) AS data',[plan.document_version_id,row.page_number,uuidv7()]);
    const job=result.rows[0].data;
    await dispatcher.dispatch(envelopeFromRaw(job));waiting=true;
   }catch{errors.push(`page_${row.page_number}_unavailable`);}
  }
  if(waiting){await db("UPDATE learning_preparations SET state='running',original_recovery=$2::jsonb,error_code=NULL WHERE id=$1",[plan.id,JSON.stringify({...progress,errors:[...new Set(errors)]})]);return true;}
  let visuals:Awaited<ReturnType<typeof recoverOriginalVisuals>>;
  if(records.length)try{visuals=await recoverOriginalVisuals(input.database,actor,plan.document_version_id,AbortSignal.timeout(120000));}catch{errors.push('visual_recovery_unavailable');}
  await input.database.withTenant(actor,async tx=>{
   const current=(await tx.query<{original_recovery:OriginalRecoveryProgress}>('SELECT original_recovery FROM learning_preparations WHERE id=$1 FOR UPDATE',[plan.id])).rows[0];
   if(current.original_recovery.phase==='complete')return;
   const result=records.length?await repairOriginalImports(tx,plan,actor.learnerId,visuals,records,true):undefined;
   if(records.length&&!result)errors.push('recognition_structure_not_preserved');
   // A failed visual recovery must not strand answer batches for other,
   // independently readable originals that were already queued.
   const pendingBatches=(await tx.query<{pending:boolean}>("SELECT EXISTS(SELECT 1 FROM learning_batches WHERE preparation_id=$1 AND state IN ('waiting','running')) AS pending",[plan.id])).rows[0]?.pending??false;
   const state=result?.missingCount||pendingBatches?'running':result&&result.readyCount>=result.targetCount?'complete':'partial';
   await tx.query("UPDATE learning_preparations SET original_recovery=$2::jsonb,state=$3,error_code=$4 WHERE id=$1",[plan.id,JSON.stringify({...progress,phase:'complete',errors:[...new Set(errors)]}),state,state==='partial'?'original_structure_review_required':null]);
  });
  return false;
 };
}
