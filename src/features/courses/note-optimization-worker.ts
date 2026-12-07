import {prepareTextOutput} from '@/features/energy/server';
import {deliveredText} from '@/features/energy/usage-server';
import {visibleCharacters} from '@/features/energy/usage-v2';
import {noteTarget} from './note-optimization';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {CourseActor} from './store';
import {createMiniMaxTeacher} from '@/features/tutoring/teacher-minimax';
import {runNoteOptimization,type OptimizationCheckpoint,type NoteRange} from './note-optimization';
import type {CourseSource,NoteNode} from './model';

type OptimizationJob={id:string;input:Record<string,unknown>};
export async function processNoteOptimization(runtime:PostgresRuntime,actor:CourseActor,job:OptimizationJob,hooks:{live:()=>Promise<unknown>;publish:(body:Record<string,unknown>,usage:unknown,complete:boolean)=>Promise<unknown>},signal?:AbortSignal){
 const base=job.input.sourceNoteBody as Record<string,unknown>;
 if(!base?.content)throw Error('not_found');
 const selected=noteTarget(base.content as NoteNode,job.input.range as NoteRange|undefined).content;
 const text=deliveredText(selected),desired=Math.min(2400000,Math.max(2000,Math.ceil(visibleCharacters(text)*1.5)));
 await prepareTextOutput([text,String(job.input.userInstruction??'')],desired,desired);
 const prior=(await runtime.withTenant(actor,tx=>tx.query<{body:Record<string,unknown>}>('SELECT body FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3',[job.id,actor.workspaceId,actor.learnerId]))).rows[0]?.body;
 const model=createMiniMaxTeacher(process.env,undefined,{feature:'course.notes',maxOutputTokens:8192,maxReplyChars:40000,timeoutMs:120000,webSearch:false});
 if(!model)throw Error('teacher_unavailable');
 const metadata={sources:base.sources??[],content:base.content,presentation:base.presentation,contentFormat:'tiptap-markdown-v1',noteRole:'organization-preview',optimizationVersion:1,previewState:'generating',targetNoteId:job.input.noteId,targetVersion:job.input.version,targetNotebookVersion:job.input.notebookVersion,instruction:job.input.instruction,parentCandidateId:job.input.parentCandidateId,selectionRange:job.input.range,originalRange:job.input.originalRange};
 const result=await runNoteOptimization({content:base.content as NoteNode,sources:(base.sources??[]) as CourseSource[],presentation:base.presentation,instruction:String(job.input.instruction??'优化排版并润色表达，保留全部知识内容。'),range:job.input.range as NoteRange|undefined,checkpoint:prior?.optimizationCheckpoint as OptimizationCheckpoint|undefined},{
  answer:async(system,input,schema)=>{await hooks.live();return model.answer(system,[{role:'user',content:JSON.stringify(input)}],signal,schema);},
  save:async checkpoint=>{await hooks.live();await hooks.publish({...metadata,optimizationCheckpoint:checkpoint},checkpoint.receipts,false);},
 });
 await hooks.live();
 await hooks.publish({...metadata,content:result.content,presentation:result.presentation,summary:result.summary,selectionRange:result.range,optimizationCheckpoint:result.checkpoint,previewState:'pending'},result.checkpoint.receipts,true);
}
