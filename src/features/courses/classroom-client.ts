'use client';
import type {AudioSourceLanguage} from '@/features/audio/source-language';
import {saveLearningPreferences} from '@/features/continuity/client';
import {learningFetch} from '@/features/auth/learning-session';
import {readSiteAiStatus} from '@/features/ai/site-consent-browser';
import type {ClassroomDraft,ClassroomRecord,ClassroomMaterial,MaterialReference} from './classroom-model';
import {classroomCache,type CachedRecordingPart} from './classroom-cache';
import {uploadWorkspaceFile} from '@/features/uploads/client';
import {flushProgressiveSlices} from './slice-outbox';

const recordingUploads=new Map<string,Promise<void>>();
const backgroundSyncs=new Map<string,Promise<void>>();

export async function classroomRequest<T>(path='',body?:unknown,ownerId?:string,signal?:AbortSignal,audioSourceLanguage?:AudioSourceLanguage|null):Promise<T>{
 let response:Response;try{response=await learningFetch('/api/v1/classrooms'+(path.startsWith('?')?path:path?'/'+path:''),{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{...(body!==undefined?{'content-type':'application/json'}:{}),...(ownerId?{'x-expected-learner-id':ownerId}:{}),...(audioSourceLanguage?{'x-sushua-audio-language':audioSourceLanguage}:audioSourceLanguage===null?{'x-sushua-legacy-audio':'1'}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{}),signal:signal??AbortSignal.timeout(30000)});}catch{throw Object.assign(Error('暂时无法连接，录音已保存在本机。'),{code:'connection_failed'});}
 const value=await response.json();if(!response.ok)throw Object.assign(Error(value.error?.message??'课堂暂时无法同步。'),{code:value.error?.code,status:response.status});return value.data;
}
export function createClassroomSync(initial:ClassroomDraft,onChange:(draft:ClassroomDraft)=>void){
 let draft=initial,record:ClassroomRecord|undefined,creating:Promise<ClassroomRecord>|undefined;
 let chain=Promise.resolve(),uploadFailed=false;
 const attachments=new Map<string,Promise<void>>();
 const actor=async()=>{const status=await readSiteAiStatus().catch(()=>{throw Error('暂时无法确认学习身份，请联网后重试。');});if(status.learnerId!==draft.ownerId)throw Error('学习身份已变化，请回到原账号同步。');};
 async function ensure(){
  // Upload and finish endpoints still verify the current owner on every write.
  if(record)return record;
  await actor();
  if(draft.workspaceId){record=await classroomRequest<ClassroomRecord>(draft.id);return record;}
  creating??=classroomRequest<ClassroomRecord>('',{id:draft.id,title:draft.title,courseId:draft.courseId,settings:draft.settings,materials:draft.materials,notebookId:draft.notebookId},draft.ownerId,undefined,draft.audioSourceLanguage??null).then(async result=>{
   if(draft.settings.detail!=='custom')void saveLearningPreferences(draft.ownerId,{noteDetail:draft.settings.detail}).catch(()=>{});record=result;draft={...draft,workspaceId:result.workspaceId};await classroomCache.linkWorkspace(draft.id,draft.ownerId,result.workspaceId);onChange(draft);return result;
  }).finally(()=>{creating=undefined;});return creating;
 }
 async function send(part:CachedRecordingPart){
  if(part.uploaded)return;
  const key=draft.ownerId+':'+draft.id+':'+part.sequence;
  const pending=recordingUploads.get(key);if(pending)return pending;
  const task=(async()=>{
   const r=await ensure();
   const response=await learningFetch(`/api/v1/workspaces/${r.workspaceId}/course/recording-chunks?session=${draft.id}`,{method:'POST',credentials:'same-origin',headers:{'content-type':(part.blob.type||draft.mime).split(';')[0],'x-recording-sequence':String(part.sequence),'x-expected-learner-id':draft.ownerId},body:part.blob,signal:AbortSignal.timeout(20000)});
   if(!response.ok){const value=await response.json().catch(()=>({}));throw Error(value.error?.message??'片段尚未同步，已保存在本机。');}
   await classroomCache.uploaded(part);
  })();
  recordingUploads.set(key,task);
  try{await task;}finally{if(recordingUploads.get(key)===task)recordingUploads.delete(key);}
 }
 async function syncAttachment(id:string){
  const prior=attachments.get(id);if(prior)return prior;
  const task=(async()=>{
   const r=await ensure();await actor();
   const attachment=(await classroomCache.attachments(draft.id,draft.ownerId)).find(a=>a.id===id);if(!attachment)return;
   if(!attachment.documentVersionId){
    Object.assign(attachment,await uploadWorkspaceFile({workspaceId:r.workspaceId,file:new File([attachment.blob],attachment.name,{type:attachment.blob.type}),key:attachment.id,mode:'study_material',audioTranscriptionConsent:true}));
    await classroomCache.attachment(attachment);
   }
   await classroomRequest(draft.id+'/materials',{action:'attach',material:{workspaceId:r.workspaceId,documentVersionId:attachment.documentVersionId}},draft.ownerId);
  })();attachments.set(id,task);
  try{await task;}finally{attachments.delete(id);}
 }
 return {
  ensure,
  syncAttachment,
  async material(action:'attach'|'remove',material:MaterialReference){await ensure();await actor();return classroomRequest<ClassroomMaterial[]>(draft.id+'/materials',{action,material},draft.ownerId);},
  update(value:ClassroomDraft){draft={...value,...(draft.workspaceId?{workspaceId:draft.workspaceId}:{})};},
  enqueue(part:CachedRecordingPart){const next=chain.then(async()=>{if(uploadFailed){for(const pending of await classroomCache.parts(draft.id,draft.ownerId))if(pending.sequence<=part.sequence)await send(pending);uploadFailed=false;}else await send(part);});chain=next.catch(()=>{uploadFailed=true;});return next;},
  async finish(){
   const r=await ensure(),parts=await classroomCache.parts(draft.id,draft.ownerId);
   if(draft.expectedParts!==undefined&&parts.length!==draft.expectedParts)throw Error('本机录音片段尚未保存完整，请下载录音备份。');
   const result=await classroomRequest<ClassroomRecord>(draft.id+'/finish',{manifest:{durationMs:Math.ceil(draft.durationMs),chunks:parts.map(({sequence,sha256,size})=>({sequence,sha256,size})),...(draft.segments?{segments:draft.segments.filter(s=>s.sequence<parts.length)}:{})},marks:draft.marks,cards:draft.cards},draft.ownerId);
   const key=draft.ownerId+':'+draft.id;
   if(!backgroundSyncs.has(key)){
    const background=(async()=>{
     await chain;
     for(const part of await classroomCache.parts(draft.id,draft.ownerId))await send(part);
     for(const attachment of await classroomCache.attachments(draft.id,draft.ownerId))await syncAttachment(attachment.id);
     await flushProgressiveSlices(r.workspaceId,draft.id);
     const latest=await classroomRequest<ClassroomRecord>(draft.id);
     if(latest.uploadComplete===true)await classroomCache.remove(draft.id,draft.ownerId);
    })();
    backgroundSyncs.set(key,background);
    void background.catch(()=>{/* Keep every unsynchronized local copy for recovery. */}).finally(()=>{if(backgroundSyncs.get(key)===background)backgroundSyncs.delete(key);});
   }
   return {...result,workspaceId:r.workspaceId};
  },
 };
}
