import {readTranscriptPreviews} from './transcript-preview';
import {isEnergyUnlimited} from '@/features/energy/server';
import {queueLiveSummaries,readLiveSummaries} from './live-summaries';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {createHash} from 'node:crypto';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {normalizedWavDuration} from '@/features/audio/audio-wav';
import {createLearningPreparation} from '@/features/learning/preparation';
import {getJobDispatcherServer} from '@/features/jobs/dispatcher-server';
import {CommittedDeckTitleConflict,createFlashcardDeckModule} from '@/features/flashcards/deck-create-module';
import {createFlashcardGenerationRequestModule} from '@/features/flashcards/generation-request-module';
import {readCourseBody} from './request-body';
import {putCourseMedia,courseMediaUrl} from './media-storage';
import {createProgressiveStore,ownProgressiveCourse} from './progressive-store';
import {COURSE_LIMITS} from './progressive-model';
import {verifiedSourceUrl,type SourceStorage} from '@/features/documents/block-source-module';
import {getStorageServer} from '@/features/storage/server';
import type {CourseActor} from './store';
export const sessionIdValid=(id:unknown):id is string=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id);
export async function receiveProgressiveSlice(request:Request,a:CourseActor){
 const id=new URL(request.url).searchParams.get('session');const sequence=Number(request.headers.get('x-recording-sequence'));const startMs=Number(request.headers.get('x-recording-start-ms'));const endMs=Number(request.headers.get('x-recording-end-ms'));
 if(!sessionIdValid(id)||request.headers.get('x-recording-sequence')===null||request.headers.get('x-recording-start-ms')===null||request.headers.get('content-type')?.split(';')[0]!=='audio/wav'||!Number.isInteger(sequence)||sequence<0||sequence>COURSE_LIMITS.maxSequence||!Number.isInteger(startMs)||!Number.isInteger(endMs)||startMs<0||endMs<=startMs||endMs>COURSE_LIMITS.durationMs)throw Error('invalid_request');
 const wav=await readCourseBody(request,700000);const durationMs=normalizedWavDuration(wav,20000);if(Math.abs(endMs-startMs-durationMs)>100)throw Error('invalid_request');const hash=createHash('sha256').update(wav).digest('hex');const runtime=getPostgresServerRuntime();
 const key=`course-recordings/${a.workspaceId}/${a.learnerId}/${id}/wav/${sequence}-${hash}`;
 // Persist the bytes before queueing; the worker never relies on a browser-held request.
 await runtime.withTenant(a,async tx=>{await ownProgressiveCourse(tx,a);await requireSiteOrTaskConsent(tx,a.learnerId,undefined);if(!(await tx.query("SELECT id FROM course_sessions WHERE id=$1 AND state='active'",[id])).rows.length)throw Error('not_found');});
 await putCourseMedia(key,wav,'audio/wav');
 return runtime.withTenant(a,async tx=>{await ownProgressiveCourse(tx,a);await requireSiteOrTaskConsent(tx,a.learnerId,undefined);await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['live-transcript:'+a.learnerId]);const prior=(await tx.query<{sha256:string;start_ms:number;end_ms:number;state:string;text_content:string}>('SELECT sha256,start_ms,end_ms,state,text_content FROM course_session_slices WHERE session_id=$1 AND sequence=$2',[id,sequence])).rows[0];if(prior){if(prior.sha256!==hash||prior.start_ms!==startMs||prior.end_ms!==endMs)throw Error('idempotency_conflict');return {text:prior.text_content,state:prior.state,replayed:true};}
 const session=(await tx.query<{duration_ms:number}>("SELECT duration_ms FROM course_sessions WHERE id=$1 AND state='active' FOR UPDATE",[id])).rows[0];if(!session)throw Error('not_found');
 const neighbors=(await tx.query<{sequence:number;start_ms:number;end_ms:number}>('SELECT sequence,start_ms,end_ms FROM course_session_slices WHERE session_id=$1 AND sequence IN ($2,$3)',[id,sequence-1,sequence+1])).rows;if(neighbors.some(n=>n.sequence<sequence?n.end_ms>startMs+100:n.start_ms<endMs-100))throw Error('invalid_request');
 const daily=(await tx.query<{total:string}>("SELECT coalesce(sum(duration_ms),0)::text AS total FROM (SELECT p.end_ms-p.start_ms AS duration_ms FROM course_session_slices p JOIN course_sessions s ON s.id=p.session_id WHERE p.learner_id=$1 AND s.kind='classroom' AND p.object_key IS NOT NULL AND p.created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' UNION ALL SELECT duration_ms FROM course_live_slices WHERE learner_id=$1 AND created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai') daily",[a.learnerId])).rows[0];if(!await isEnergyUnlimited(tx)&&Number(daily.total)+durationMs>COURSE_LIMITS.dailyLiveMs)throw Error('live_transcript_quota_exceeded');
 await tx.query('INSERT INTO course_session_slices(workspace_id,learner_id,session_id,sequence,start_ms,end_ms,sha256,object_key,live_recorded) VALUES($1,$2,$3,$4,$5,$6,$7,$8,true)',[a.workspaceId,a.learnerId,id,sequence,startMs,endMs,hash,key]);await tx.query("INSERT INTO course_work_items(workspace_id,learner_id,session_id,kind,item_key,input) VALUES($1,$2,$3,'asr',$4,$5) ON CONFLICT DO NOTHING",[a.workspaceId,a.learnerId,id,'asr:'+sequence,JSON.stringify({sequence})]);const work=(await tx.query<{id:string}>("SELECT id FROM course_work_items WHERE session_id=$1 AND item_key=$2",[id,'asr:'+sequence])).rows[0];await tx.query("SELECT energy_work_begin_v1('work',$1)",[work.id]);await tx.query(`UPDATE course_sessions SET duration_ms=greatest(duration_ms,$2),
 state=CASE WHEN state IN ('complete','partial') AND EXISTS(SELECT 1 FROM classroom_records r WHERE r.id=$1 AND r.final_manifest IS NOT NULL) THEN 'finishing' ELSE state END,
 revision=revision+1,updated_at=now() WHERE id=$1`,[id,endMs]);
 await tx.query("UPDATE course_work_items SET state='queued',run_after=now() WHERE session_id=$1 AND kind='finalize' AND state='complete'",[id]);
 return {state:'queued',text:''};});
}
type ProgressiveRouteDependencies={runtime?:PostgresRuntime;preparation?:Pick<ReturnType<typeof createLearningPreparation>,'ensure'|'tick'>;dispatcher?:ReturnType<typeof getJobDispatcherServer>;flashcardGeneration?:Pick<ReturnType<typeof createFlashcardGenerationRequestModule>,'schedule'>;sourceStorage?:SourceStorage};
export async function progressiveRoute(request:Request,a:CourseActor,resource:string,dependencies:ProgressiveRouteDependencies={}){
 const runtime=dependencies.runtime??getPostgresServerRuntime(),store=createProgressiveStore(runtime);const url=new URL(request.url);const parts=resource.split('/');const id=parts[1];
 if(resource==='section-context'){const document=url.searchParams.get('document');if(!sessionIdValid(document))throw Error('invalid_request');return runtime.withTenant(a,async tx=>{await ownProgressiveCourse(tx,a);return (await tx.query('SELECT n.id AS "sectionId",s.id AS "sessionId",s.title,n.start_ms AS "startMs",n.end_ms AS "endMs",r.id AS "classroomId",r.course_id AS "folderId" FROM course_note_sections n JOIN course_sessions s ON s.id=n.session_id LEFT JOIN classroom_records r ON r.id=s.id AND r.learner_id=s.learner_id WHERE n.document_version_id=$1 AND s.workspace_id=$2 AND s.learner_id=$3',[document,a.workspaceId,a.learnerId])).rows[0]??null;});}
 if(resource==='note-settings'){if(request.method==='GET')return store.settings(a);const body=JSON.parse((await readCourseBody(request,10000)).toString());if(!Number.isInteger(body.revision)||body.revision<0)throw Error('invalid_request');return store.saveSettings(a,body.settings,body.revision);}
 if(resource==='sessions'&&request.method==='GET')return store.list(a,url.searchParams.get('cursor')??undefined);
 if(resource==='sessions'){const body=JSON.parse((await readCourseBody(request,10000)).toString());if(!sessionIdValid(body.id)||typeof body.title!=='string'||!body.title.trim()||body.title.length>200||!['classroom','file','bilibili'].includes(body.kind)||body.kind!=='classroom'||body.sourceDocumentId)throw Error('invalid_request');return store.create(a,body);}
 if(!sessionIdValid(id))throw Error('invalid_request');
 if(parts[2]==='transcript-topics'&&parts.length===3)return (await import('./transcript-topic-store')).transcriptTopicRoute(request,runtime,a,id);
 if(parts[2]==='section-note'&&request.method==='POST'){
  const body=JSON.parse((await readCourseBody(request,10000)).toString());
  if(!body||Object.keys(body).some(key=>key!=='sectionId')||!sessionIdValid(body.sectionId))throw Error('invalid_request');
  return (await import('./manual-section-note')).startSectionNote(runtime,a,id,body.sectionId);
 }
 if(parts[2]==='transcript-organization')return (await import('./transcript-organization-api')).transcriptOrganizationRoute(request,runtime,a,id);
 if(parts[2]==='summaries'){await store.view(a,id);if(request.method==='POST'){await runtime.withTenant(a,tx=>requireSiteOrTaskConsent(tx,a.learnerId,undefined));await queueLiveSummaries(runtime,a,id,true);await runtime.withTenant(a,async tx=>{await tx.query("UPDATE course_work_items SET state='queued',run_after=now() WHERE session_id=$1 AND kind='live_summary' AND state='failed'",[id]);await tx.query("UPDATE classroom_live_summaries SET state='queued',error=NULL WHERE session_id=$1 AND state='failed'",[id]);});}return {items:await readLiveSummaries(runtime,a,id)};}
 if(parts[2]==='media'){const start=Number(url.searchParams.get('startMs')??0),end=Number(url.searchParams.get('endMs')??start+600000);if(!Number.isInteger(start)||start<0||!Number.isInteger(end)||end<=start||end>COURSE_LIMITS.durationMs)throw Error('invalid_request');await store.view(a,id);const slices=(await runtime.withTenant(a,tx=>tx.query<{object_key:string;startMs:number;endMs:number}>('SELECT object_key,start_ms AS "startMs",end_ms AS "endMs" FROM course_session_slices WHERE session_id=$1 AND object_key IS NOT NULL AND end_ms>$2 AND start_ms<$3 ORDER BY start_ms LIMIT 1000',[id,start,end]))).rows;if(slices.length)return {clips:await Promise.all(slices.map(async s=>({url:await courseMediaUrl(s.object_key),startMs:s.startMs,endMs:s.endMs})))};const original=await store.fileSourceMedia(a,id);if(!original)return {clips:[]};return {clips:[{url:await verifiedSourceUrl(dependencies.sourceStorage??getStorageServer(),original.asset,3600),startMs:0,endMs:original.durationMs}]};}
 const readView=async(cursor=0,transcriptCursor=0)=>{const view=await store.view(a,id,cursor,transcriptCursor);return {...view,transcriptPreviews:['active','finishing'].includes(view.session.state)?await readTranscriptPreviews(a,id):[]};};
 const previewRevision=(previews:unknown)=>createHash('sha256').update(JSON.stringify(previews)).digest('hex').slice(0,16);
 if(parts[2]==='transcript-events')return snapshotStream(request,async()=>{
  const state=await runtime.withTenant(a,async tx=>{const session=(await tx.query<{state:string}>("SELECT s.state FROM course_sessions s JOIN workspaces w ON w.id=s.workspace_id WHERE s.id=$1 AND s.workspace_id=$2 AND s.learner_id=$3 AND w.created_by_learner_id=$3 AND w.deleted_at IS NULL",[id,a.workspaceId,a.learnerId])).rows[0];if(!session)throw Error('not_found');return session.state;});
  return {state,transcriptPreviews:['active','finishing'].includes(state)?await readTranscriptPreviews(a,id):[]};
 },v=>v.state+':'+previewRevision(v.transcriptPreviews),v=>!['active','finishing'].includes(v.state));
 if(parts[2]==='events')return snapshotStream(request,()=>readView(),v=>v.session.revision+':'+previewRevision(v.transcriptPreviews),v=>!v.recordingUploadPending&&!['active','finishing'].includes(v.session.state));
 if(parts[2]==='learn'&&request.method==='GET'){
  const sectionId=url.searchParams.get('section'),kind=url.searchParams.get('kind');if(!sessionIdValid(sectionId)||kind!=='cards')throw Error('invalid_request');
  return runtime.withTenant(a,async tx=>{
   await ownProgressiveCourse(tx,a);
   const section=(await tx.query<{document_version_id:string}>("SELECT document_version_id FROM course_note_sections WHERE id=$1 AND session_id=$2 AND workspace_id=$3 AND learner_id=$4",[sectionId,id,a.workspaceId,a.learnerId])).rows[0];if(!section?.document_version_id)throw Error('sources_not_ready');
   const job=(await tx.query<{jobId:string|null}>('SELECT read_section_flashcard_job_v1($1,$2,$3) AS "jobId"',[id,sectionId,section.document_version_id])).rows[0];
   return {workspaceId:a.workspaceId,learnerId:a.learnerId,sessionId:id,sectionId,documentVersionId:section.document_version_id,jobId:job?.jobId??undefined};
  });
 }
 if(parts[2]==='learn'){
  const body=JSON.parse((await readCourseBody(request,10000)).toString());if(!sessionIdValid(body.sectionId)||!['practice','cards'].includes(body.kind))throw Error('invalid_request');const key=request.headers.get('idempotency-key');if(!key||key.length>200)throw Error('invalid_request');
  const section=(await runtime.withTenant(a,async tx=>{await ownProgressiveCourse(tx,a);await requireSiteOrTaskConsent(tx,a.learnerId,undefined);return tx.query<{document_version_id:string;note_id:string;ordinal:number}>("SELECT document_version_id,note_id,ordinal FROM course_note_sections WHERE id=$1 AND session_id=$2 AND workspace_id=$3 AND learner_id=$4 AND state='ready'",[body.sectionId,id,a.workspaceId,a.learnerId]);})).rows[0];if(!section?.document_version_id)throw Error('sources_not_ready');
  const retain=async(resourceId:string)=>runtime.withTenant(a,tx=>tx.query('INSERT INTO course_section_learning(workspace_id,learner_id,section_id,kind,resource_id,request_key) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',[a.workspaceId,a.learnerId,body.sectionId,body.kind,resourceId,key]));
  if(body.kind==='practice'){const preparation=dependencies.preparation??createLearningPreparation(runtime);const prepared=await preparation.ensure(a,section.document_version_id,3,{intent:'count',count:3,documentKind:'material'});await preparation.tick(dependencies.dispatcher??getJobDispatcherServer());await retain(prepared.id);return {id:prepared.id,href:`/courses/${a.workspaceId}?tab=practice&document=${section.document_version_id}`};}
  const decks=createFlashcardDeckModule(runtime),legacyKey='section:'+body.sectionId;
  const legacy=await runtime.withTenant(a,async tx=>(await tx.query('SELECT 1 FROM flashcard_deck_requests WHERE workspace_id=$1 AND learner_id=$2 AND client_key=$3',[a.workspaceId,a.learnerId,legacyKey])).rows.length>0);
  let deck:Awaited<ReturnType<typeof decks.create>>|undefined;
  if(legacy)deck=await decks.create(a,{workspaceId:a.workspaceId,title:'小节重点闪卡',clientKey:legacyKey});
  else for(let index=1;index<=100;index++){
   try{deck=await decks.create(a,{workspaceId:a.workspaceId,title:`第 ${section.ordinal+1} 节 · 重点闪卡${index>1?` ${index}`:''}`,clientKey:`section-cards-v2:${body.sectionId}:${index}`});break;}
   catch(error){if(!(error instanceof CommittedDeckTitleConflict))throw error;}
  }
  if(!deck)throw Error('flashcard_deck_title_conflict');
  const scheduled=await (dependencies.flashcardGeneration??createFlashcardGenerationRequestModule(runtime)).schedule(a,{deckId:deck.deck.id,documentVersionId:section.document_version_id,requestedCount:5,idempotencyKey:key,budget:{maxTokens:240000,maxCostFen:100}});await (dependencies.dispatcher??getJobDispatcherServer()).dispatch(scheduled.job);await retain(scheduled.job.id);return {id:scheduled.job.id,href:`/courses/${a.workspaceId}?tab=cards&document=${section.document_version_id}`};
 }
 if(request.method==='GET'){const cursor=Number(url.searchParams.get('cursor')??0),tc=Number(url.searchParams.get('transcriptCursor')??0);if(!Number.isInteger(cursor)||cursor<0||!Number.isInteger(tc)||tc<0)throw Error('invalid_request');return readView(cursor,tc);}
 const body=JSON.parse((await readCourseBody(request,1000000)).toString());if(body.action&&!['finish','retry','cancel','read','position'].includes(body.action))throw Error('invalid_request');return store.update(a,id,body);
}
export async function snapshotStream<T>(request:Request,read:()=>Promise<T>,revision:(v:T)=>string,terminal:(v:T)=>boolean){
 await read();const encoder=new TextEncoder();let closed=false,timer:ReturnType<typeof setTimeout>|undefined;let stop:()=>void=()=>{};
 const stream=new ReadableStream<Uint8Array>({start(controller){let last='';const until=Date.now()+55000;stop=()=>{if(closed)return;closed=true;clearTimeout(timer);request.signal.removeEventListener('abort',stop);try{controller.close();}catch{}};request.signal.addEventListener('abort',stop,{once:true});const tick=async()=>{if(closed)return;try{const value=await read();if(closed)return;const rev=revision(value);if(rev!==last){last=rev;controller.enqueue(encoder.encode(`id: ${rev}\nevent: snapshot\ndata: ${JSON.stringify(value)}\n\n`));}else controller.enqueue(encoder.encode(': keepalive\n\n'));if(terminal(value)||Date.now()>until){stop();return;}}catch{if(!closed)controller.enqueue(encoder.encode('event: unavailable\ndata: {}\n\n'));stop();return;}timer=setTimeout(()=>void tick(),500);};void tick();},cancel(){stop();}});
 return new Response(stream,{headers:{'content-type':'text/event-stream; charset=utf-8','cache-control':'private, no-store','x-accel-buffering':'no'}});
}
export async function courseChatStream(request:Request,a:CourseActor,id:string){if(!sessionIdValid(id))throw Error('invalid_request');const runtime=getPostgresServerRuntime();return snapshotStream(request,()=>runtime.withTenant(a,async tx=>{await ownProgressiveCourse(tx,a);const job=(await tx.query<{state:string;attempt:number}>('SELECT state,attempt FROM course_jobs WHERE id=$1 AND kind=\'chat\'',[id])).rows[0];if(!job)throw Error('not_found');const draft=(await tx.query<{text_content:string;revision:number;attempt:number}>('SELECT text_content,revision,attempt FROM course_chat_drafts WHERE job_id=$1',[id])).rows[0];return {state:job.state,attempt:job.attempt,text:draft?.attempt===job.attempt?draft.text_content:'',revision:draft?.revision??0};}),v=>`${v.state}:${v.attempt}:${v.revision}`,v=>['complete','failed','cancelled'].includes(v.state));}
