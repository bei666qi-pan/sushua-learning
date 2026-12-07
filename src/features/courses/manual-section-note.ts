import type {PostgresRuntime} from '@/db/postgres/runtime';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {ownProgressiveCourse} from './progressive-store';
import {SECTION_NOTE_SCHEMA,parseSectionNote} from './section-note-output';
import {validateCourseStreamValue} from './text-stream';
import type {CourseActor} from './store';

/** Reuse the section's durable work and never replay an uncertain model call. */
export async function startSectionNote(runtime:PostgresRuntime,actor:CourseActor,sessionId:string,sectionId:string){
 return runtime.withTenant(actor,async tx=>{
  await ownProgressiveCourse(tx,actor);await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
  const session=(await tx.query<{state:string}>("SELECT state FROM course_sessions WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 FOR UPDATE",[sessionId,actor.workspaceId,actor.learnerId])).rows[0];
  if(!session||session.state==='cancelled')throw Error('not_found');
  const section=(await tx.query<{ordinal:number;note_id:string|null;sequences:number[]}>("SELECT ordinal,note_id,sequences FROM course_note_sections WHERE id=$1 AND session_id=$2 AND workspace_id=$3 AND learner_id=$4 FOR UPDATE",[sectionId,sessionId,actor.workspaceId,actor.learnerId])).rows[0];
  if(!section)throw Error('not_found');if(section.note_id)return {state:'ready'};
  const slices=(await tx.query<{sequence:number;state:string;text_content:string}>("SELECT sequence,state,text_content FROM course_session_slices WHERE session_id=$1 AND sequence=ANY($2::int[]) ORDER BY sequence",[sessionId,section.sequences])).rows;
  if(!section.sequences.length||slices.length!==section.sequences.length||slices.some(slice=>slice.state!=='ready')||!slices.some(slice=>slice.text_content.trim()))throw Error('sources_not_ready');
  const item=(await tx.query<{id:string;state:string}>("SELECT id,state FROM course_work_items WHERE session_id=$1 AND kind='section' AND section_id=$2 FOR UPDATE",[sessionId,sectionId])).rows[0];
  if(item){
   const drafts=(await tx.query<{state:string;response:{reply:string}|null;sources:unknown}>("SELECT state,response,sources FROM course_note_drafts WHERE work_item_id=$1",[item.id])).rows;
   let recoverOnly=false;
   if(drafts.length===1&&drafts[0].state==='rejected'&&drafts[0].response&&Array.isArray(drafts[0].sources))try{const reply=drafts[0].response.reply;validateCourseStreamValue(JSON.parse(reply),SECTION_NOTE_SCHEMA);parseSectionNote(reply,drafts[0].sources.length);recoverOnly=true;}catch{/* A retry may generate a new result. */}
   if(!['queued','running'].includes(item.state)){
    if(drafts.some(draft=>draft.state==='sent'))throw Error('note_generation_uncertain');
    await tx.query("UPDATE course_work_items SET state='queued',error=NULL,lease_token=NULL,lease_until=NULL,run_after=now(),input=input||$2::jsonb WHERE id=$1",[item.id,JSON.stringify({manualSection:true,recoverOnly})]);
   }else await tx.query("UPDATE course_work_items SET input=input||'{\"manualSection\":true}'::jsonb WHERE id=$1",[item.id]);
  }else await tx.query("INSERT INTO course_work_items(workspace_id,learner_id,session_id,kind,item_key,section_id,input) VALUES($1,$2,$3,'section',$4,$5,'{\"manualSection\":true}'::jsonb)",[actor.workspaceId,actor.learnerId,sessionId,`section:${section.ordinal}`,sectionId]);
  await tx.query("UPDATE course_note_sections SET state='queued',error=NULL WHERE id=$1 AND state IN ('ready','failed')",[sectionId]);
  await tx.query('UPDATE course_sessions SET revision=revision+1,updated_at=now() WHERE id=$1',[sessionId]);
  return {state:'queued'};
 });
}
