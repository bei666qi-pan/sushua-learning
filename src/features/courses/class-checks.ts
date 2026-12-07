import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {createLearningPreparation} from '@/features/learning/preparation';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import type {CourseActor} from './store';
import {selectClassCheckSections,classCheckState,type ClassCheckRound,type ClassCheckItem,type ClassCheckSection,type ClassCheckProgress,type ClassCheckProgressSection} from './class-checks-model';
export type {ClassCheckRound,ClassCheckItem,ClassCheckItemStatus,ClassCheckState,ClassCheckProgress,ClassCheckProgressSection} from './class-checks-model';
type Preparation=Pick<ReturnType<typeof createLearningPreparation>,'ensure'>;
type Dependencies={enabled?:boolean;preparation?:Preparation;preparationFactory?:(runtime:PostgresRuntime)=>Preparation};
type RoundRow={id:string;sessionId:string;state:ClassCheckRound['state'];automatic:boolean};
type ItemRow=ClassCheckItem&{questionType:'auto'|'single_choice'|'short_answer';ordinal:number;ownsPreparation:boolean};
const roundColumns='id,session_id AS "sessionId",state,automatic';
const itemColumns='section_id AS "sectionId",title,start_ms AS "startMs",end_ms AS "endMs",status,document_version_id AS "documentVersionId",preparation_id AS "preparationId",question_version_id AS "questionVersionId",error_code AS "errorCode",question_type AS "questionType",ordinal,owns_preparation AS "ownsPreparation"';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
async function own(tx:TenantTransaction,a:CourseActor){if(!(await tx.query('SELECT id FROM workspaces WHERE id=$1 AND created_by_learner_id=$2 AND deleted_at IS NULL FOR SHARE',[a.workspaceId,a.learnerId])).rows.length)throw Error('not_found');}
function view(round:RoundRow,items:ItemRow[],remainingCount:number):ClassCheckRound{return {id:round.id,sessionId:round.sessionId,state:round.state,selectedCount:items.length,readyCount:items.filter(i=>i.status==='ready').length,remainingCount,items:items.map(i=>({sectionId:i.sectionId,questionType:i.questionType,title:i.title,startMs:i.startMs,endMs:i.endMs,status:i.status,...(i.documentVersionId?{documentVersionId:i.documentVersionId}:{}),...(i.preparationId?{preparationId:i.preparationId}:{}),...(i.questionVersionId?{questionVersionId:i.questionVersionId}:{}),...(i.errorCode?{errorCode:i.errorCode}:{})}))};}
/** Actual source validity is checked again on every read; old question identities are never replaced. */
const sourceValid=`EXISTS(SELECT 1 FROM question_sources s WHERE s.question_version_id=v.id AND s.document_version_id=$2)
 AND NOT EXISTS(SELECT 1 FROM question_sources s JOIN blocks b ON b.id=s.block_id JOIN document_versions dv ON dv.id=s.document_version_id JOIN documents d ON d.id=dv.document_id
 WHERE s.question_version_id=v.id AND (b.deleted_at IS NOT NULL OR d.deleted_at IS NOT NULL OR dv.status<>'ready' OR b.source_hash<>s.source_hash OR strpos(sushua_source_representation(b.text,b.markdown,b.block_type::text,s.source_representation),s.source_quote)=0))`;
async function stopOwnedPreparation(tx:TenantTransaction,a:CourseActor,item:ItemRow,errorCode:string){
 if(!item.ownsPreparation||!item.preparationId)return;
 await tx.query("UPDATE jobs SET state='cancelled',cancel_reason=$4,finished_at=now(),updated_at=now() WHERE workspace_id=$2 AND learner_id=$3 AND state IN ('queued','running','cancel_requested') AND id IN(SELECT job_id FROM learning_batches WHERE preparation_id=$1)",[item.preparationId,a.workspaceId,a.learnerId,errorCode]);
 await tx.query("UPDATE learning_preparations SET state='failed',error_code=$2,lease_until=NULL,updated_at=now() WHERE id=$1 AND state IN ('waiting','running','paused')",[item.preparationId,errorCode]);
}
export function createClassChecksStore(runtime:PostgresRuntime,dependencies:Dependencies={}){
 const enabled=dependencies.enabled??['1','true','yes','on'].includes((process.env.FEATURE_COURSE_LEARNING_CHECKS??'').trim().toLowerCase());
 async function reconcile(a:CourseActor,roundId:string):Promise<ClassCheckRound>{
  return runtime.withTenant(a,async tx=>{
   await own(tx,a);const round=(await tx.query<RoundRow>(`SELECT ${roundColumns} FROM course_learning_checks WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 FOR UPDATE`,[roundId,a.workspaceId,a.learnerId])).rows[0];if(!round)throw Error('not_found');
   const session=(await tx.query<{state:string}>('SELECT state FROM course_sessions WHERE id=$1',[round.sessionId])).rows[0];if(!session)throw Error('not_found');
   const items=(await tx.query<ItemRow>(`SELECT ${itemColumns} FROM course_learning_check_items WHERE round_id=$1 ORDER BY ordinal`,[roundId])).rows;
   for(const item of items){
    const answered=item.questionVersionId&&(await tx.query<{answered:boolean}>("SELECT EXISTS(SELECT 1 FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE r.question_version_id=$1 AND r.workspace_id=$2 AND a.learner_id=$3 AND r.correctness<>'ungraded') AS answered",[item.questionVersionId,a.workspaceId,a.learnerId])).rows[0]?.answered;
    const sourceChanged=!answered&&item.documentVersionId&&(await tx.query<{changed:boolean}>(`SELECT EXISTS(SELECT 1 FROM document_versions v JOIN documents d ON d.id=v.document_id WHERE v.id=$1 AND v.workspace_id=$3 AND d.current_version_id IS DISTINCT FROM v.id) OR EXISTS(SELECT 1 FROM question_versions v JOIN questions q ON q.id=v.question_id WHERE v.id=$2 AND v.workspace_id=$3 AND q.current_version_id IS DISTINCT FROM v.id) AS changed`,[item.documentVersionId,item.questionVersionId??null,a.workspaceId])).rows[0]?.changed;
    if(sourceChanged){await stopOwnedPreparation(tx,a,item,'source_changed');item.status='unavailable';item.errorCode='source_changed';await tx.query("UPDATE course_learning_check_items SET status='unavailable',error_code='source_changed' WHERE round_id=$1 AND section_id=$2",[roundId,item.sectionId]);continue;}
    const document=item.documentVersionId?(await tx.query<{valid:boolean}>(`SELECT EXISTS(SELECT 1 FROM document_versions v JOIN documents d ON d.id=v.document_id WHERE v.id=$1 AND v.workspace_id=$2 AND v.status='ready' AND d.deleted_at IS NULL AND EXISTS(SELECT 1 FROM blocks b WHERE b.document_version_id=v.id AND b.deleted_at IS NULL)) AS valid`,[item.documentVersionId,a.workspaceId])).rows[0]?.valid:false;
    if(item.questionVersionId){
     const valid=document&&(await tx.query<{valid:boolean}>(`SELECT q.status='ready' AND NOT q.excluded_from_practice AND (($4='auto' AND q.type::text IN ('single_choice','multiple_choice','true_false','short_answer')) OR q.type::text=$4) AND ${sourceValid} AS valid FROM question_versions v JOIN questions q ON q.id=v.question_id WHERE v.id=$1 AND v.workspace_id=$3`,[item.questionVersionId,item.documentVersionId,a.workspaceId,item.questionType??'single_choice'])).rows[0]?.valid;
     if(!valid){item.status='unavailable';item.errorCode='source_unavailable';}else{item.status='ready';item.errorCode=undefined;}
    }else if(session.state==='cancelled'){item.status='cancelled';item.errorCode='session_cancelled';}
    else if(!document){item.status='partial';item.errorCode='insufficient_sources';}
    else if(item.preparationId&&!['cancelled','unavailable'].includes(item.status)){
     const question=(await tx.query<{id:string}>(`SELECT v.id FROM learning_generation_items i JOIN question_versions v ON v.id=i.question_version_id JOIN questions q ON q.id=v.question_id
      WHERE i.preparation_id=$1 AND q.workspace_id=$3 AND q.status='ready' AND NOT q.excluded_from_practice AND (($4='auto' AND q.type::text IN ('single_choice','multiple_choice','true_false','short_answer')) OR q.type::text=$4) AND q.current_version_id=v.id AND ${sourceValid} ORDER BY i.ordinal LIMIT 1`,[item.preparationId,item.documentVersionId,a.workspaceId,item.questionType??'single_choice'])).rows[0];
     if(question){item.questionVersionId=question.id;item.status='ready';item.errorCode=undefined;}
     else{const preparation=(await tx.query<{state:string;error_code:string|null}>('SELECT state,error_code FROM learning_preparations WHERE id=$1',[item.preparationId])).rows[0];if(!preparation||['complete','partial','failed','paused'].includes(preparation.state)){item.status='partial';item.errorCode=preparation?.error_code??'no_check_question';}else{item.status='preparing';item.errorCode=undefined;}}
    }
    await tx.query('UPDATE course_learning_check_items SET status=$3,question_version_id=coalesce(question_version_id,$4),error_code=$5 WHERE round_id=$1 AND section_id=$2',[roundId,item.sectionId,item.status,item.questionVersionId??null,item.errorCode??null]);
   }
   round.state=session.state==='cancelled'&&items.every(i=>i.status==='cancelled')?'cancelled':classCheckState(items);
   await tx.query('UPDATE course_learning_checks SET state=$2,updated_at=now() WHERE id=$1 AND state IS DISTINCT FROM $2',[roundId,round.state]);
   const remaining=(await tx.query<{count:number}>("SELECT count(*)::int AS count FROM course_note_sections n WHERE n.session_id=$1 AND n.state='ready' AND NOT EXISTS(SELECT 1 FROM course_learning_check_items i WHERE i.section_id=n.id AND i.learner_id=$2)",[round.sessionId,a.learnerId])).rows[0].count;
   return view(round,items,remaining);
  });
 }
 async function schedule(a:CourseActor,roundId:string){
  if(!enabled)return;
  const sections=(await runtime.withTenant(a,async tx=>{await own(tx,a);return tx.query<{section_id:string}>('SELECT section_id FROM course_learning_check_items WHERE round_id=$1 AND status=\'queued\' ORDER BY ordinal',[roundId]);})).rows;
  for(const section of sections){
   // Hold the session lock while ensure persists its bounded request. Cancellation waits
   // for this short creation transaction; it cannot race a new task into a cancelled session.
   await runtime.withTenant(a,async tx=>{
    await own(tx,a);const round=(await tx.query<{session_id:string}>('SELECT session_id FROM course_learning_checks WHERE id=$1 AND workspace_id=$2 AND learner_id=$3',[roundId,a.workspaceId,a.learnerId])).rows[0];if(!round)return;
    const session=(await tx.query<{state:string}>('SELECT state FROM course_sessions WHERE id=$1 FOR SHARE',[round.session_id])).rows[0];
    const item=(await tx.query<ItemRow>(`SELECT ${itemColumns} FROM course_learning_check_items WHERE round_id=$1 AND section_id=$2 FOR UPDATE`,[roundId,section.section_id])).rows[0];if(!item||item.status!=='queued')return;
    if(session?.state==='cancelled'){await tx.query("UPDATE course_learning_check_items SET status='cancelled',error_code='session_cancelled' WHERE round_id=$1 AND section_id=$2",[roundId,item.sectionId]);return;}
    const changed=item.documentVersionId&&(await tx.query<{changed:boolean}>('SELECT d.current_version_id IS DISTINCT FROM v.id AS changed FROM document_versions v JOIN documents d ON d.id=v.document_id WHERE v.id=$1 AND v.workspace_id=$2',[item.documentVersionId,a.workspaceId])).rows[0]?.changed;if(changed){await tx.query("UPDATE course_learning_check_items SET status='unavailable',error_code='source_changed' WHERE round_id=$1 AND section_id=$2",[roundId,item.sectionId]);return;}
    const valid=item.documentVersionId&&(await tx.query('SELECT v.id FROM document_versions v JOIN documents d ON d.id=v.document_id WHERE v.id=$1 AND v.workspace_id=$2 AND v.status=\'ready\' AND d.deleted_at IS NULL AND d.current_version_id=v.id AND EXISTS(SELECT 1 FROM blocks b WHERE b.document_version_id=v.id AND b.deleted_at IS NULL)',[item.documentVersionId,a.workspaceId])).rows.length;
    if(!valid){await tx.query("UPDATE course_learning_check_items SET status='partial',error_code='insufficient_sources' WHERE round_id=$1 AND section_id=$2",[roundId,item.sectionId]);return;}
    await requireSiteOrTaskConsent(tx,a.learnerId,undefined);
    // Match ensure's document lock before testing ownership; a concurrent explicit
    // practice request must never be mistaken for a preparation owned by this check.
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`learning:${a.workspaceId}:${item.documentVersionId}`]);
    const prior=(await tx.query<{id:string}>('SELECT id FROM learning_preparations WHERE workspace_id=$1 AND document_version_id=$2 ORDER BY round_number DESC,created_at DESC LIMIT 1',[a.workspaceId,item.documentVersionId])).rows[0];
    const scoped:PostgresRuntime={withTenant:async(context,operation)=>{if(context.learnerId!==a.learnerId||context.workspaceId!==a.workspaceId)throw Error('class_check_context_mismatch');return operation(tx);},close:async()=>{}};
    const prepared=await (dependencies.preparation??dependencies.preparationFactory?.(scoped)??createLearningPreparation(scoped)).ensure(a,item.documentVersionId!,3,{intent:'count',count:1,documentKind:'material'});
    await tx.query("UPDATE course_learning_check_items SET status='preparing',preparation_id=$3,owns_preparation=$4,error_code=NULL WHERE round_id=$1 AND section_id=$2",[roundId,item.sectionId,prepared.id,!prior]);
   });
  }
 }
 const store={
  async ensure(a:CourseActor,sessionId:string,input:{requestKey:string;automatic?:boolean}):Promise<ClassCheckRound>{
   if(!uuid(sessionId)||typeof input.requestKey!=='string'||!input.requestKey.trim()||input.requestKey.length>200)throw Error('invalid_request');
   const round=await runtime.withTenant(a,async tx=>{
    await own(tx,a);const session=(await tx.query<{state:string;title:string;kind:string;learningChecksRequested:boolean}>('SELECT state,title,kind,learning_checks_requested AS "learningChecksRequested" FROM course_sessions WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 FOR UPDATE',[sessionId,a.workspaceId,a.learnerId])).rows[0];if(!session)throw Error('not_found');if(session.state==='cancelled')throw Error('session_cancelled');
    const existing=(await tx.query<RoundRow>(`SELECT ${roundColumns} FROM course_learning_checks WHERE session_id=$1 AND learner_id=$2 AND (request_key=$3 OR automatic AND $4) ORDER BY created_at LIMIT 1`,[sessionId,a.learnerId,input.requestKey,!!input.automatic])).rows[0];if(existing)return existing;
    if(!enabled)throw Error('class_checks_disabled');await requireSiteOrTaskConsent(tx,a.learnerId,undefined);
    if(session.kind!=='classroom'||!['complete','partial'].includes(session.state))throw Error('session_not_finished');if(input.automatic&&!session.learningChecksRequested)throw Error('session_checks_not_enrolled');
    const candidates=(await tx.query<ClassCheckSection>(`SELECT n.id,n.ordinal,n.start_ms AS "startMs",n.end_ms AS "endMs",coalesce(art.title,$4||' · 小节 '||(n.ordinal+1)) AS title,n.document_version_id AS "documentVersionId",n.state,
     EXISTS(SELECT 1 FROM jsonb_array_elements(s.marks) m WHERE m->>'type'='question' AND (m->>'seconds')::numeric*1000>=n.start_ms AND (m->>'seconds')::numeric*1000<n.end_ms) AS "questionMarked",
     EXISTS(SELECT 1 FROM course_learning_check_items i WHERE i.section_id=n.id AND i.learner_id=$3) AS checked
     FROM course_note_sections n JOIN course_sessions s ON s.id=n.session_id LEFT JOIN course_artifacts art ON art.id=n.note_id
     WHERE n.session_id=$1 AND n.workspace_id=$2 AND n.learner_id=$3 ORDER BY n.ordinal`,[sessionId,a.workspaceId,a.learnerId,session.title])).rows;
    const selected=selectClassCheckSections(candidates);const id=uuidv7();const inserted=(await tx.query<RoundRow>(`INSERT INTO course_learning_checks(id,workspace_id,learner_id,session_id,request_key,automatic,state) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING ${roundColumns}`,[id,a.workspaceId,a.learnerId,sessionId,input.requestKey,!!input.automatic,selected.length?'queued':'partial'])).rows[0];
    for(const [ordinal,s] of selected.entries())await tx.query('INSERT INTO course_learning_check_items(round_id,workspace_id,learner_id,section_id,ordinal,title,start_ms,end_ms,document_version_id,question_type) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,a.workspaceId,a.learnerId,s.id,ordinal,s.title,s.startMs,s.endMs,s.documentVersionId,'auto']);return inserted;
   });
   await schedule(a,round.id);return reconcile(a,round.id);
  },
  async read(a:CourseActor,sessionId:string):Promise<ClassCheckRound|null>{const round=await runtime.withTenant(a,async tx=>{await own(tx,a);if(!(await tx.query('SELECT id FROM course_sessions WHERE id=$1 AND workspace_id=$2 AND learner_id=$3',[sessionId,a.workspaceId,a.learnerId])).rows.length)throw Error('not_found');return (await tx.query<{id:string}>('SELECT id FROM course_learning_checks WHERE session_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1',[sessionId])).rows[0];});return round?reconcile(a,round.id):null;},
  reconcile,
  async resume(a:CourseActor,sessionId:string){const rounds=(await runtime.withTenant(a,async tx=>{await own(tx,a);if(!(await tx.query('SELECT id FROM course_sessions WHERE id=$1 AND workspace_id=$2 AND learner_id=$3',[sessionId,a.workspaceId,a.learnerId])).rows.length)throw Error('not_found');return tx.query<{id:string}>('SELECT id FROM course_learning_checks WHERE session_id=$1 AND workspace_id=$2 AND learner_id=$3 AND state IN (\'queued\',\'running\') ORDER BY created_at',[sessionId,a.workspaceId,a.learnerId]);})).rows;for(const r of rounds){await schedule(a,r.id);await reconcile(a,r.id);}},
  async progress(a:CourseActor):Promise<ClassCheckProgress>{
   const ids=(await runtime.withTenant(a,async tx=>{await own(tx,a);return tx.query<{id:string}>('SELECT id FROM course_learning_checks WHERE workspace_id=$1 AND learner_id=$2 ORDER BY created_at DESC,id DESC LIMIT 100',[a.workspaceId,a.learnerId]);})).rows;
   const rounds:ClassCheckRound[]=[];for(const r of ids)rounds.push(await reconcile(a,r.id));
   const sections=(await runtime.withTenant(a,tx=>tx.query<ClassCheckProgressSection>(`SELECT n.id AS "sectionId",n.session_id AS "sessionId",coalesce(i.title,art.title,s.title||' · 小节 '||(n.ordinal+1)) AS title,n.start_ms AS "startMs",n.end_ms AS "endMs",
    CASE WHEN i.status IS NOT NULL THEN i.status WHEN s.state='cancelled' THEN 'cancelled' WHEN n.state='failed' THEN 'failed' WHEN n.state<>'ready' THEN 'processing' ELSE 'unchecked' END AS status,
    i.question_version_id AS "questionVersionId",latest.correctness AS "latestCorrectness",latest.answered_at AS "answeredAt"
    FROM course_note_sections n JOIN course_sessions s ON s.id=n.session_id LEFT JOIN course_artifacts art ON art.id=n.note_id
    LEFT JOIN LATERAL(SELECT ci.* FROM course_learning_check_items ci JOIN course_learning_checks r ON r.id=ci.round_id WHERE ci.section_id=n.id AND ci.learner_id=$2 ORDER BY r.created_at DESC LIMIT 1) i ON true
    LEFT JOIN LATERAL(SELECT res.correctness,res.answered_at FROM responses res JOIN attempts attempt ON attempt.id=res.attempt_id WHERE res.workspace_id=n.workspace_id AND attempt.learner_id=n.learner_id AND res.question_version_id=i.question_version_id ORDER BY res.answered_at DESC,res.id DESC LIMIT 1) latest ON true
    WHERE n.workspace_id=$1 AND n.learner_id=$2 AND s.kind='classroom' ORDER BY s.created_at DESC,n.ordinal`,[a.workspaceId,a.learnerId]))).rows;
   const retests=await runtime.withTenant(a,async tx=>{
    const available=(await tx.query<{available:string|null}>("SELECT to_regclass('public.course_retests')::text AS available")).rows[0]?.available;if(!available)return [];
    return (await tx.query<{questionVersionId:string;state:'scheduled'|'preparing'|'ready';dueAt:Date}>("SELECT question_version_id AS \"questionVersionId\",state,due_at AS \"dueAt\" FROM course_retests WHERE workspace_id=$1 AND learner_id=$2 AND state IN ('scheduled','preparing','ready')",[a.workspaceId,a.learnerId])).rows;
   });
   const retestMap=new Map(retests.map(r=>[r.questionVersionId,r]));for(const section of sections){const retest=section.questionVersionId?retestMap.get(section.questionVersionId):undefined;if(retest){section.retestState=retest.state;section.retestDueAt=retest.dueAt;}}
   const counts=(await runtime.withTenant(a,tx=>tx.query<{readySectionCount:number;remainingSectionCount:number}>(`SELECT count(*)::int AS "readySectionCount",count(*) FILTER(WHERE NOT EXISTS(SELECT 1 FROM course_learning_check_items i WHERE i.section_id=n.id AND i.learner_id=$2))::int AS "remainingSectionCount" FROM course_note_sections n JOIN course_sessions s ON s.id=n.session_id WHERE n.workspace_id=$1 AND n.learner_id=$2 AND n.state='ready' AND s.kind='classroom' AND s.state IN ('complete','partial')`,[a.workspaceId,a.learnerId]))).rows[0];
   return {rounds,sections,...counts};
  }
 };
 return store;
}
/** Worker recovery is durable; this schedules bounded preparations, never calls a model. */
export async function advanceClassChecks(runtime:PostgresRuntime,a:CourseActor,sessionId:string,dependencies:Dependencies={}):Promise<ClassCheckRound|null>{
 const enabled=dependencies.enabled??['1','true','yes','on'].includes((process.env.FEATURE_COURSE_LEARNING_CHECKS??'').trim().toLowerCase());if(!enabled)return null;
 const state=await runtime.withTenant(a,async tx=>{await own(tx,a);return (await tx.query<{state:string;kind:string;learningChecksRequested:boolean}>('SELECT state,kind,learning_checks_requested AS "learningChecksRequested" FROM course_sessions WHERE id=$1 AND workspace_id=$2 AND learner_id=$3',[sessionId,a.workspaceId,a.learnerId])).rows[0];});
 if(!state||state.kind!=='classroom'||!['complete','partial'].includes(state.state))return null;
 const store=createClassChecksStore(runtime,dependencies);if(state.learningChecksRequested)await store.ensure(a,sessionId,{requestKey:'automatic:end:'+sessionId,automatic:true});await store.resume(a,sessionId);return store.read(a,sessionId);
}
/** Called with the owned session already locked by its cancellation transaction. */
export async function cancelClassChecksTx(tx:TenantTransaction,a:CourseActor,sessionId:string){
 if(!(await tx.query<{available:string|null}>("SELECT to_regclass('public.course_learning_checks')::text AS available")).rows[0]?.available)return;
 const owned=`SELECT i.preparation_id FROM course_learning_check_items i JOIN course_learning_checks r ON r.id=i.round_id WHERE r.session_id=$1 AND i.learner_id=$2 AND i.owns_preparation AND i.status IN ('queued','preparing')`;
 await tx.query(`UPDATE jobs SET state='cancelled',cancel_reason='class_check_cancelled',finished_at=now(),updated_at=now() WHERE workspace_id=$3 AND learner_id=$2 AND state IN ('queued','running','cancel_requested') AND id IN(SELECT b.job_id FROM learning_batches b WHERE b.preparation_id IN(${owned}))`,[sessionId,a.learnerId,a.workspaceId]);
 await tx.query(`UPDATE learning_preparations SET state='failed',error_code='class_check_cancelled',lease_until=NULL,updated_at=now() WHERE id IN(${owned}) AND state IN ('waiting','running','paused')`,[sessionId,a.learnerId]);
 await tx.query("UPDATE course_learning_check_items SET status='cancelled',error_code='session_cancelled' WHERE round_id IN(SELECT id FROM course_learning_checks WHERE session_id=$1 AND learner_id=$2) AND status IN ('queued','preparing')",[sessionId,a.learnerId]);
 await tx.query("UPDATE course_learning_checks r SET state='cancelled',updated_at=now() WHERE r.session_id=$1 AND r.learner_id=$2 AND NOT EXISTS(SELECT 1 FROM course_learning_check_items i WHERE i.round_id=r.id AND i.status='ready')",[sessionId,a.learnerId]);
}
