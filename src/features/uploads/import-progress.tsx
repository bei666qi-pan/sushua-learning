'use client';
import {useUiText} from '@/i18n/text';

import {LiveTranscriptPreview} from '../courses/transcript-preview-view';
import React,{useCallback,useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {observePreparation} from '../learning/preparation-observer';
import {MaterialImportResult} from './import-result';
import {PreparationResult} from '../learning/preparation-result';
import type {PreparationView} from '../learning/preparation';
import {needsParseRetry,retryPreparation} from '../learning/retry';
import type {ImportGameProgress} from './import-waiting-game';
import Link from 'next/link';
import type {ImportItem} from './import-session';
import {readCourse} from '../courses/client';
import type {CourseDetail} from '../courses/model';
import {useResumableRead} from '@/hooks/use-resumable-read';

function ProgressiveImportProgress({workspace,itemId,documentId,onProgress}:{workspace:string;itemId:string;documentId:string;onProgress?: (id:string,progress:ImportGameProgress)=>void}){
 const uiText = useUiText();

 const [course,setCourse]=useState<CourseDetail>();
 const read=useCallback((signal:AbortSignal)=>readCourse<CourseDetail>(workspace,signal),[workspace]);
 const {error,refresh,reload}=useResumableRead(read,setCourse);
 const source=course?.documents.find(document=>document.versionId===documentId);
 const material=course?.materials?.find(entry=>entry.documentVersionId===documentId);
 const notesReady=!!material?.readySections;
 const failed=source?.status==='failed'||material?.status==='failed';
 const courseState:NonNullable<ImportGameProgress['courseState']>=failed?(notesReady?'partial':'failed'):material?.sessionId&&material.status==='complete'?(notesReady?'complete':'partial'):material?.sessionId&&['partial','cancelled'].includes(material.status)?'partial':'processing';
 useEffect(()=>{onProgress?.(itemId,{courseState,courseNotesReady:notesReady,error:error||undefined});},[itemId,onProgress,courseState,notesReady,error]);
 useEffect(()=>{if(courseState!=='processing'||error)return;const timer=setInterval(()=>void refresh(),6000);return()=>clearInterval(timer);},[courseState,error,refresh]);
 const message=error?'暂时无法读取整理进度，资料已保存。':courseState==='failed'?'整理未完成，原资料已保存。':courseState==='partial'?'部分内容未完成，原资料和已有成果已保存。':courseState==='complete'?'整理结果可查看。':'资料已保存，正在整理笔记。';
 const href=material?.sessionId?`/courses/${workspace}?tab=notes&session=${material.sessionId}`:`/courses/${workspace}?tab=materials`;
 return <div className="unified-import-progress"><p role={error||failed?'alert':'status'}>{uiText(message)}</p>{error&&<Button variant="outline" onClick={()=>void reload()}>{uiText("重新连接")}</Button>}{material?.sessionId&&courseState==='processing'&&!notesReady&&<LiveTranscriptPreview workspaceId={workspace} sessionId={material.sessionId}/>}<Link href={href}>{material?.sessionId?(notesReady?uiText("查看分章笔记"):uiText("边生成边看")):uiText("查看课程资料")}</Link></div>;
}
export function ImportProgress({workspace,item,onUpdate,onProgress}:{workspace:string;item:ImportItem;onUpdate:(item:ImportItem)=>void;onProgress?:(id:string,progress:ImportGameProgress)=>void}){
 const uiText = useUiText();

 const [value,setValue]=useState<PreparationView>(),[error,setError]=useState(''),[revision,setRevision]=useState(0),[busy,setBusy]=useState(false);
 const documentId=item.upload?.documentVersionId??item.documentVersionId;
 useEffect(()=>{const refresh=()=>setRevision(n=>n+1);window.addEventListener('sushua:energy-resumed',refresh);return()=>window.removeEventListener('sushua:energy-resumed',refresh);},[]);
 useEffect(()=>{
  if(!documentId||item.deferPreparation)return;
  return observePreparation(workspace,documentId,next=>{setValue(next);setError('');onProgress?.(item.id,{value:next});},cause=>{const message=cause instanceof Error?cause.message:'暂时无法读取整理进度';setError(message);onProgress?.(item.id,{error:message});});
 },[workspace,documentId,revision,item.id,item.deferPreparation,onProgress]);
 async function retry(){if(busy||!documentId)return;setBusy(true);try{const upload=await retryPreparation({workspaceId:workspace,documentVersionId:documentId,parseFailed:needsParseRetry(value),upload:item.upload,assetId:value?.assetId,preparation:item.settings});if(upload)onUpdate({...item,upload});setRevision(n=>n+1);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 if(item.deferPreparation&&documentId)return <ProgressiveImportProgress workspace={workspace} itemId={item.id} documentId={documentId} onProgress={onProgress}/>;
 return <div className="unified-import-progress">{error&&<div role="alert"><p>{uiText.error(error)}</p><Button variant="outline" onClick={()=>setRevision(n=>n+1)}>{uiText("重新连接")}</Button></div>}{value?<>{value.recognitionNotice&&!(value.readyCount>0&&['complete','partial'].includes(value.state))&&<p role="status">{value.recognitionNotice.sourceTextUnreliable?uiText("部分页面文字异常，未用于生成"):value.recognitionNotice.budgetLimited?uiText("增强识别达到限额"):uiText("部分页面增强识别未完成")}，{value.recognitionNotice.pageCount} {uiText("页保留普通识别。")}<Link href={value.recognitionNotice.sourceTextUnreliable?`${value.learnHref}${value.learnHref.includes('?')?'&':'?'}view=source`:`/source-review/${value.documentVersionId}`}>{uiText("核对原文")}</Link></p>}{value.documentKind!=='questions'&&value.errorCode!=='document_kind_uncertain'?<MaterialImportResult value={value} onRetry={()=>void retry()} busy={busy}/>:<PreparationResult value={value} hideQueueNotice onRetry={()=>void retry()} onPurposeChanged={next=>{setValue(next);onProgress?.(item.id,{value:next});onUpdate({...item,settings:{documentKind:next.documentKind==='questions'?'questions':'material'},upload:item.upload?{...item.upload,preparation:{documentKind:next.documentKind==='questions'?'questions':'material'}}:undefined});}}/>}</>:!error?<p role="status">{uiText("文件已保存，正在读取整理进度…")}</p>:null}</div>;
}
