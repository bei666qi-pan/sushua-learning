'use client';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useEffect,useRef,useState} from 'react';
import dynamic from 'next/dynamic';
import {FileText,Plus,Upload,X} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {LoadingState} from '@/components/ui/loading-state';
import {Field,FieldLabel} from '@/components/ui/field';
import {classroomRequest,createClassroomSync} from './classroom-client';
import {classroomCache,type ClassroomAttachment} from './classroom-cache';
import type {ClassroomDraft,ClassroomMaterial,MaterialReference} from './classroom-model';
import type {CourseDocument} from './model';
import {validateStudyFile} from '@/features/uploads/file-policy';
import {reparseWorkspaceFile} from '@/features/uploads/client';
const SourceReviewPanel=dynamic(()=>import('@/features/documents/source-review-panel').then(module=>module.SourceReviewPanel),{ssr:false,loading:()=> <LoadingState label="正在读取课件…" skeleton/>});

export const materialStatus=(status:string)=>status==='ready'?'已就绪':status==='failed'?'解析失败':status==='unavailable'?'资料已不可用':'正在解析';
type Sync=ReturnType<typeof createClassroomSync>;
type Prepared={draft:ClassroomDraft;sync:Sync};

/** Files share the recording's durable cache; upload failures never touch its microphone. */
export function useClassroomMaterials(draft:ClassroomDraft|undefined,prepare:()=>Promise<Prepared>,saveFiles:(files:File[])=>Promise<void>){
 const [files,setFiles]=useState<ClassroomAttachment[]>([]),[references,setReferences]=useState<ClassroomMaterial[]>([]),[errors,setErrors]=useState<Record<string,string>>({}),[busy,setBusy]=useState<string[]>([]),[error,setError]=useState('');
 const current=useRef(draft),prepareRef=useRef(prepare),saveRef=useRef(saveFiles),tasks=useRef(new Set<Promise<unknown>>());current.current=draft;prepareRef.current=prepare;saveRef.current=saveFiles;
 const reloadLocal=useCallback(async()=>{const d=current.current;if(d)setFiles(await classroomCache.attachments(d.id,d.ownerId));},[]);
 const refresh=useCallback(async()=>{const d=current.current;if(d?.workspaceId)setReferences(await classroomRequest<ClassroomMaterial[]>(d.id+'/materials',undefined,d.ownerId));},[]);
 const run=useCallback(async(id:string,fn:()=>Promise<unknown>)=>{
  setBusy(ids=>[...ids,id]);setErrors(all=>({...all,[id]:''}));
  const task=fn();tasks.current.add(task);
  try{await task;await reloadLocal();await refresh();setError('');}catch(cause){setErrors(all=>({...all,[id]:(cause as Error).message}));}
  finally{tasks.current.delete(task);setBusy(ids=>ids.filter(key=>key!==id));}
 },[reloadLocal,refresh]);
 useEffect(()=>{setFiles([]);setReferences([]);void reloadLocal().catch(e=>setError(e.message));},[draft?.id,draft?.ownerId,reloadLocal]);
 useEffect(()=>{if(draft?.workspaceId)void refresh().catch(e=>setError(e.message));},[draft?.workspaceId,refresh]);
 const pending=references.some(ref=>!['ready','failed','unavailable'].includes(ref.status));
 useEffect(()=>{if(!pending)return;const timer=setInterval(()=>{if(document.visibilityState==='visible')void refresh().catch(e=>setError(e.message));},3000);return()=>clearInterval(timer);},[pending,refresh]);
 async function retry(id:string){await run(id,async()=>{const prepared=await prepareRef.current();await prepared.sync.syncAttachment(id);});}
 async function addFiles(selected:File[]){
  const d=current.current;if(!d||!selected.length)return;
  // Saving the whole selection is one tracked operation, including its local writes.
  await run('selection',async()=>{
   const local=await classroomCache.attachments(d.id,d.ownerId);
   const remote=d.workspaceId?await classroomRequest<ClassroomMaterial[]>(d.id+'/materials'):d.materials;
   const count=remote.length+local.filter(file=>!file.documentVersionId||!remote.some(ref=>ref.documentVersionId===file.documentVersionId)).length;
   if(count+selected.length>9)throw Error('每节最多关联 9 份课件和照片。');
   selected.forEach(validateStudyFile);
   const oldIds=new Set(local.map(file=>file.id));await saveRef.current(selected);
   const latest=current.current!;const saved=(await classroomCache.attachments(latest.id,latest.ownerId)).filter(file=>!oldIds.has(file.id));
   await reloadLocal();
   // Claim device-only drafts before uploading; the claim also moves cached files.
   const prepared=await prepareRef.current();
   for(const attachment of saved)await run(attachment.id,()=>prepared.sync.syncAttachment(attachment.id));
  });
 }
 async function change(action:'attach'|'remove',material:MaterialReference,localId?:string){
  await run(localId??material.documentVersionId,async()=>{
   const prepared=await prepareRef.current();await prepared.sync.material(action,material);
   if(action==='remove'&&localId)await classroomCache.removeAttachment(localId,prepared.draft.ownerId);
  });
 }
 async function removeLocal(id:string){
  const file=files.find(f=>f.id===id),d=current.current;if(!file||!d)return;
  if(file.documentVersionId&&d.workspaceId)return change('remove',{workspaceId:d.workspaceId,documentVersionId:file.documentVersionId},id);
  await run(id,()=>classroomCache.removeAttachment(id,d.ownerId));
 }
 async function reparse(id:string){await run(id,async()=>{
  const prepared=await prepareRef.current(),file=(await classroomCache.attachments(prepared.draft.id,prepared.draft.ownerId)).find(row=>row.id===id);
  if(!file?.assetId)throw Error('请重新选择这份课件。');
  const result=await reparseWorkspaceFile({assetId:file.assetId,key:`classroom:${file.id}:reparse:${file.jobId}`});await classroomCache.attachment({...file,jobId:result.jobId});
 });}
 const rows=[...references.map(ref=>({...ref,local:files.find(file=>file.documentVersionId===ref.documentVersionId)})),...files.filter(file=>!references.some(ref=>ref.documentVersionId===file.documentVersionId)).map(file=>({workspaceId:draft?.workspaceId??'',documentVersionId:file.documentVersionId??file.id,title:file.name,status:'local',local:file}))];
 return {rows,busy,errors,error,count:draft?.workspaceId?rows.length:rows.length||draft?.materials.length||0,addFiles,retry,change,removeLocal,reparse,refresh,
  async flush(){while(tasks.current.size)await Promise.allSettled([...tasks.current]);},
 };
}

export function ClassroomMaterialList({items,children}:{items:ClassroomMaterial[];children?:(item:ClassroomMaterial)=>React.ReactNode}){
 const uiText = useUiText();

 if(!items.length)return null;
 return <ul className="classroom-material-list" aria-label={uiText("本节课件")}>{items.map(item=><li key={item.documentVersionId}><FileText aria-hidden="true"/><div><span>{item.title}</span><small role="status">{materialStatus(item.status)}</small></div>{children?.(item)}</li>)}</ul>;
}

export function ClassroomMaterialPicker({open,onOpenChange,controller,courseId,documents,disabled=false}:{open:boolean;onOpenChange:(open:boolean)=>void;controller:ReturnType<typeof useClassroomMaterials>;courseId:string;documents:CourseDocument[];disabled?:boolean}){
 const uiText = useUiText();

 const input=useRef<HTMLInputElement>(null);
 const available=documents.filter(d=>d.mode!=='question_bank'&&!controller.rows.some(row=>row.workspaceId===courseId&&row.documentVersionId===d.versionId));
 return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="classroom-material-dialog"><DialogHeader><DialogTitle>{uiText("本节课件")}</DialogTitle><DialogDescription className="sr-only">{uiText("上传文件或关联已有资料，录音会继续。")}</DialogDescription></DialogHeader>
  <Button variant="outline" disabled={disabled||controller.count>=9||controller.busy.includes('selection')} onClick={()=>input.current?.click()}><Upload data-icon="inline-start"/>{uiText("上传课件")}</Button>
  <input ref={input} type="file" multiple hidden aria-label={uiText("上传本节课件")} onChange={event=>{const files=Array.from(event.target.files??[]);event.target.value='';void controller.addFiles(files);}}/>
  {controller.error&&<p role="alert" className="nb-error">{controller.error}<Button variant="ghost" onClick={()=>void controller.refresh()}>{uiText("重新读取")}</Button></p>}
  {controller.errors.selection&&<p role="alert" className="nb-error">{controller.errors.selection}</p>}
  <ul className="classroom-material-list" aria-label={uiText("已添加课件")}>{controller.rows.map(row=>{
   const id=row.local?.id??row.documentVersionId,working=controller.busy.includes(id),error=controller.errors[id];
   return <li key={id}><FileText aria-hidden="true"/><div><span>{row.title}</span><small role="status">{working?uiText("正在保存…"):error?uiText("尚未同步"):row.status==='local'?uiText("已存本机，待同步"):materialStatus(row.status)}</small>{error&&<p role="alert">{uiText.error(error)}</p>}</div>
    {(error||row.status==='local')&&row.local&&<Button size="sm" variant="ghost" disabled={disabled||working} onClick={()=>void controller.retry(row.local!.id)}>{uiText("重试")}</Button>}
    {row.status==='failed'&&row.local?.assetId&&<Button size="sm" variant="ghost" disabled={disabled||working} onClick={()=>void controller.reparse(row.local!.id)}>{uiText("重试解析")}</Button>}
    <Button size="icon" variant="ghost" aria-label={uiText("移除课件：{v0}", {v0: String(row.title)})} disabled={disabled||working||controller.busy.includes('selection')} onClick={()=>void(row.local?controller.removeLocal(row.local.id):controller.change('remove',row))}><X/></Button>
   </li>;
  })}</ul>
  {!controller.rows.length&&<p className="v2-muted">{uiText("还没有添加课件")}</p>}
  {!!available.length&&<details className="classroom-existing-materials"><summary>{uiText("选择已有资料")}</summary>{available.map(document=><Field key={document.id} orientation="horizontal"><FieldLabel>{document.title}</FieldLabel><Button size="sm" variant="ghost" disabled={disabled||controller.count>=9||controller.busy.includes(document.versionId)} aria-label={uiText("关联课件：{v0}", {v0: String(document.title)})} onClick={()=>void controller.change('attach',{workspaceId:courseId,documentVersionId:document.versionId})}><Plus/>{uiText("添加")}</Button></Field>)}</details>}
  {!!controller.busy.length&&<LoadingState label={uiText("正在保存课件，录音继续…")}/>}
 </DialogContent></Dialog>;
}

export function ClassroomSavedMaterials({id}:{id:string}){
 const uiText = useUiText();

 const [items,setItems]=useState<ClassroomMaterial[]>([]),[error,setError]=useState('');
 const [source,setSource]=useState<ClassroomMaterial>();
 const refresh=useCallback(()=>classroomRequest<ClassroomMaterial[]>(id+'/materials').then(value=>{setItems(value);setError('');}).catch(e=>setError(e.message)),[id]);
 useEffect(()=>{void refresh();},[refresh]);
 const pending=items.some(item=>!['ready','failed','unavailable'].includes(item.status));
 useEffect(()=>{if(!pending)return;const timer=setInterval(()=>{if(document.visibilityState==='visible')void refresh();},3000);return()=>clearInterval(timer);},[pending,refresh]);
 if(!items.length&&!error)return null;
 return <><details className="classroom-saved-materials"><summary>{uiText("本节课件")}{items.length?` · ${items.length}`:''}</summary>{error&&<p role="alert">{uiText.error(error)}<Button variant="ghost" onClick={()=>void refresh()}>{uiText("重新读取")}</Button></p>}<ClassroomMaterialList items={items}>{item=><Button variant="ghost" size="sm" disabled={item.status!=='ready'} onClick={()=>setSource(item)}>{uiText("查看原文")}</Button>}</ClassroomMaterialList></details><Dialog open={!!source} onOpenChange={open=>{if(!open)setSource(undefined);}}><DialogContent className="v2-source-dialog"><DialogHeader><DialogTitle>{source?.title??uiText("本节课件")}</DialogTitle><DialogDescription className="sr-only">{uiText("查看关联课件原文")}</DialogDescription></DialogHeader>{source&&<SourceReviewPanel key={source.documentVersionId} documentVersionId={source.documentVersionId}/>}</DialogContent></Dialog></>;
}
