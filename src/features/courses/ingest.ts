import {includeEnergySource} from '@/features/energy/server';
import {createHash} from 'node:crypto';import {getUploadServer} from '@/features/uploads/server';import type {CourseActor} from './store';
export async function ingestCourseBytes(actor:CourseActor,filename:string,bytes:Buffer,mimeType:string,key:string,purpose:'study_material'|'question_bank'='study_material'){
 if(!bytes.length||bytes.length>20000000)throw Error('source_size_exceeded');const sha256=createHash('sha256').update(bytes).digest('hex');const uploads=getUploadServer();
 const {document,plan}=await uploads.initialize(actor,{filename:filename.slice(0,180),size:bytes.length,mimeType,sha256,mode:purpose,idempotencyKey:key,siteAiConsent:true,...(mimeType.startsWith('audio/')?{audioTranscriptionConsent:true}:{})});
 await includeEnergySource(document.currentVersionId);
 const parts=[];for(const part of plan.parts){const start=(part.partNumber-1)*plan.partSizeBytes;const response=await fetch(part.url,{method:'PUT',body:new Uint8Array(bytes.subarray(start,start+plan.partSizeBytes)),signal:AbortSignal.timeout(60000)});if(!response.ok||!response.headers.get('etag'))throw Error('storage_write_failed');parts.push({partNumber:part.partNumber,etag:response.headers.get('etag')!});}
 await uploads.complete(actor,{assetId:document.assetId,uploadId:plan.uploadId,sha256,parts,idempotencyKey:key+':complete'});return document.currentVersionId;
}
export async function ingestCourseText(actor:CourseActor,title:string,text:string,key:string,purpose:'study_material'|'question_bank'='study_material'){if(Buffer.byteLength(text)>2000000)throw Error('source_size_exceeded');return ingestCourseBytes(actor,title.slice(0,150)+'.txt',Buffer.from(text,'utf8'),'text/plain',key,purpose);}
