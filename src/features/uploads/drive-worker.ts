import {open} from 'node:fs/promises';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {createShareAdapter} from './drive-adapters';
import type {DriveProvider} from './cloud-drive-link';
import type {DriveTransferCheckpoint, ShareEntry} from './drive-adapter';
import {createDriveStore,type DriveSnapshot} from './drive-store';
import {openDriveSecret} from './drive-secret';
import {downloadSharedFile} from './drive-download';
import {getUploadServer} from './server';
import {createLearningPreparation} from '../learning/preparation';
import {createProgressiveStore} from '../courses/progressive-store';
import {isAudioMedia} from './file-policy';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {includeEnergySource} from '../energy/server';
import type {UploadPreparationSettings} from './upload-purpose';
import type {CompletedPart} from '../storage/storage';
import {withGenerationLocale} from '@/i18n/generation';
import {withAudioSourceLanguage} from '@/features/audio/source-language-server';

type Checkpoint=DriveTransferCheckpoint&{upload?:{assetId:string;versionId:string;uploadId:string;sha256:string;parts:CompletedPart[]}};
type Job={id:string;workspace_id:string;learner_id:string;input:Record<string,unknown>;lease_token:string};
export async function processDriveImport(runtime:PostgresRuntime,job:Job,signal:AbortSignal,live:()=>Promise<void>){
 const actor={learnerId:job.learner_id,workspaceId:job.workspace_id},store=createDriveStore(runtime);
 const f=(await runtime.withTenant(actor,tx=>tx.query<{id:string;provider:DriveProvider;snapshot_id:string;connection_id:string|null;source_id:string;source_secret:string|null;name:string;settings:UploadPreparationSettings;enhanced_recognition:boolean;checkpoint:Checkpoint;document_version_id:string|null}>('SELECT * FROM drive_import_files WHERE id=$1 AND job_id=$2 AND workspace_id=$3 AND learner_id=$4',[job.input.driveFileId,job.id,actor.workspaceId,actor.learnerId]))).rows[0];if(!f)throw Error('not_found');
 return withGenerationLocale(f.settings.outputLocale,()=>withAudioSourceLanguage(f.settings.audioSourceLanguage,async()=>{
 const s=f.source_secret?openDriveSecret<DriveSnapshot>(f.source_secret,actor.learnerId,f.provider):await store.snapshot(actor,f.snapshot_id);
 if(s.share.provider!==f.provider)throw Error('drive_selection_changed');
 const adapter=createShareAdapter(f.provider);
 const entry=s.entries[f.source_id];if(!entry||!entry.mime||entry.folder||entry.unavailable)throw Error('drive_selection_changed');
 const cp=f.checkpoint;
 async function save(state='saving',version?:string){signal.throwIfAborted();await live();await runtime.withTenant(actor,async tx=>{const row=await tx.query("UPDATE drive_import_files SET checkpoint=$3,state=$4,document_version_id=coalesce($5,document_version_id),updated_at=now() WHERE id=$1 AND EXISTS(SELECT 1 FROM course_jobs WHERE id=$2 AND lease_token=$6 AND state='running' AND lease_until>now()) RETURNING id",[f.id,job.id,JSON.stringify(cp),state,version??null,job.lease_token]);if(!row.rows.length)throw Error('job_cancelled');});}
 let version=f.document_version_id;
 if(!version){
  // A stored original survives a crash after upload completion and after disconnect.
  if(cp.upload){const original=(await runtime.withTenant(actor,tx=>tx.query<{upload_state:string}>('SELECT upload_state FROM source_assets WHERE id=$1 AND workspace_id=$2',[cp.upload!.assetId,actor.workspaceId]))).rows[0];if(original?.upload_state==='uploaded')version=cp.upload.versionId;else if(cp.upload.parts.length){await getUploadServer().complete(actor,{...cp.upload,idempotencyKey:'drive:'+f.id+':complete'});version=cp.upload.versionId;}}
  if(!version){
   const connected=f.connection_id?await store.connection(actor,f.provider):undefined;
   if(connected&&connected.id!==f.connection_id)throw Error('drive_account_changed');
   if(!connected&&adapter.requiresConnection)throw Error('drive_login_expired');
   const credential=connected?.credential??'';
   s.token=await adapter.shareToken(s.share,credential);
   let current:ShareEntry|undefined,cursor:string|undefined;
   const cursors=new Set<string>();
   for(let page=1;page<=100;page++){
    const directory=await adapter.directory(s.share,s.token,credential,entry.parentId,page,cursor,s.entries[entry.parentId]);
    current=directory.entries.find(value=>value.id===entry.id);
    if(current||!directory.hasMore)break;
    if(directory.nextCursor){if(cursors.has(directory.nextCursor))throw Error('drive_selection_changed');cursors.add(directory.nextCursor);cursor=directory.nextCursor;}
   }
   if(!current||current.name!==entry.name||!entry.unknownSize&&current.size!==entry.size||current.unavailable||entry.revision&&current.revision!==entry.revision)throw Error('drive_selection_changed');
   const plan=await adapter.download(s.share,s.token,credential,current,{taskId:f.id,checkpoint:cp,isOwner:s.isOwner,signal,live,save});
   await save();
   const downloaded=await downloadSharedFile(plan,entry,signal);
   try{
    await live();const uploads=getUploadServer(),{document,plan}=await uploads.initialize(actor,{filename:entry.name,size:downloaded.size,mimeType:entry.mime,sha256:downloaded.sha256,mode:f.settings.documentKind==='questions'?'question_bank':'study_material',siteAiConsent:true,...(isAudioMedia(entry.mime)?{audioTranscriptionConsent:true}:{}),...(f.enhanced_recognition?{enhancedRecognition:true}:{}),idempotencyKey:'drive:'+f.id});
    cp.upload={assetId:document.assetId,versionId:document.currentVersionId,uploadId:plan.uploadId,sha256:downloaded.sha256,parts:[]};await save();
    if(isAudioMedia(entry.mime)&&isFeatureEnabled('course_progressive_learning')&&f.settings.documentKind==='material'){
     const progressive=createProgressiveStore(runtime);await progressive.create(actor,{id:document.currentVersionId,title:entry.name,kind:'file',settings:f.settings.noteSettings??(await progressive.settings(actor)).settings,sourceDocumentId:document.currentVersionId},true);
    }
    const file=await open(downloaded.path,'r');try{for(const part of plan.parts){await live();const start=(part.partNumber-1)*plan.partSizeBytes,buffer=Buffer.alloc(Math.min(plan.partSizeBytes,downloaded.size-start));await file.read(buffer,0,buffer.length,start);const response=await fetch(part.url,{method:'PUT',body:new Uint8Array(buffer),signal:AbortSignal.any([signal,AbortSignal.timeout(60000)])});const etag=response.headers.get('etag');if(!response.ok||!etag)throw Error('storage_write_failed');cp.upload.parts.push({partNumber:part.partNumber,etag});}}finally{await file.close();}
    await save();await includeEnergySource(document.currentVersionId);await uploads.complete(actor,{...cp.upload,idempotencyKey:'drive:'+f.id+':complete'});version=document.currentVersionId;
   }finally{await downloaded.cleanup();}
  }
  if(!version)throw Error('storage_write_failed');await save('saved',version);
 }
 await includeEnergySource(version);await live();
 if(!(entry.mime&&isAudioMedia(entry.mime)&&isFeatureEnabled('course_progressive_learning')&&f.settings.documentKind==='material'))await createLearningPreparation(runtime).ensure(actor,version,f.settings.difficulty??3,f.settings);
 await save('complete',version);
 await runtime.withTenant(actor,async tx=>{
  const locked=await tx.query("SELECT id FROM course_jobs WHERE id=$1 AND lease_token=$2 AND state='running' AND lease_until>now() FOR UPDATE",[job.id,job.lease_token]);if(!locked.rows.length)throw Error('job_cancelled');
  await tx.query("INSERT INTO course_artifacts(id,workspace_id,learner_id,kind,title,body) VALUES($1,$2,$3,'source',$4,$5) ON CONFLICT(id) DO NOTHING",[job.id,actor.workspaceId,actor.learnerId,f.name,JSON.stringify({provider:f.provider,url:s.share.url,documentVersionId:version})]);
  await tx.query("UPDATE course_jobs SET state='complete',result=$1,updated_at=now() WHERE id=$1 AND lease_token=$2 AND state='running'",[job.id,job.lease_token]);
 });
 }));
}
