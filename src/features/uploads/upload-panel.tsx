'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';
import {LocalizedLoading} from '@/i18n/loading-text';

import React,{useCallback,useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import {detectQuestionsWithAi,type QuestionDetection} from './detect-existing-questions';
import {readQuestionSource} from './read-question-source';
import {Icon} from '@/components/study/icon';
import {uploadErrorMessage} from './upload-error';
import {UPLOAD_ACCEPT, UPLOAD_FORMATS, validateStudyFile} from './file-policy';
import {uploadWorkspaceFile,reparseWorkspaceFile} from './client';
import {processingState,processingPercent,type ProcessingStatus} from './processing';
import {ProcessingProgress} from './processing-progress';
import {MaterialGenerationPanel} from '../questions/material-generation-panel';
import {MaterialFlashcardPanel} from '../flashcards/material-generation-panel';
import {createUploadRecoveryStore} from './recovery';
import {PreviousUploadTask} from './previous-upload-task';
import {ensureSiteAiConsent} from '../ai/site-consent-browser';

const ExistingQuestionReview=dynamic(()=>import('../legacy/legacy-upload-panel'),{loading:()=> <LocalizedLoading text="正在打开题目核对页…"/>});

type UploadPanelProps={materialUploadEnabled?:boolean;workspaceId?:string;generationEnabled?:boolean;flashcardsEnabled?:boolean;resolveWorkspace?:(file?:File)=>Promise<string>;onFileChange?:(file:File)=>void;onBusyChange?:(busy:boolean)=>void;onReadyChange?:(ready:boolean)=>void;canUpload?:boolean;children?:React.ReactNode};
export function WorkspaceUploadPanel(props:UploadPanelProps){
  return <WorkspaceUploadSession key={props.workspaceId??'file-first'} {...props}/>;
}
function WorkspaceUploadSession({materialUploadEnabled=true,workspaceId,generationEnabled=false,flashcardsEnabled=false,resolveWorkspace,onFileChange,onBusyChange,onReadyChange}:UploadPanelProps){
 const uiText = useUiText();

  const [file,setFile]=useState<File>();
  const [detected,setDetected]=useState<QuestionDetection|null>(null),[reviewing,setReviewing]=useState(false),[detecting,setDetecting]=useState(false);
  const [stage,setStage]=useState('正在识别文件内容…');
  const [detectionAttempt,setDetectionAttempt]=useState(0);
  const checked=useRef('');
  const [resolvedId,setResolvedId]=useState(workspaceId);
  const fileInput=useRef<HTMLInputElement>(null);
  const [busy,setBusy]=useState(false),[progress,setProgress]=useState(0),[error,setError]=useState('');
  const [result,setResult]=useState<Awaited<ReturnType<typeof uploadWorkspaceFile>>>();
  const key=useRef(''),active=useRef(false);
  const [processing,setProcessing]=useState<ProcessingStatus>();
  const [parsePercent,setParsePercent]=useState(0);
  const [retrying,setRetrying]=useState(false);
  const retryKey=useRef(''),retryActive=useRef(false);
  const [restored,setRestored]=useState(false);
  useEffect(()=>{
    setResult(undefined);setResolvedId(workspaceId);
    setRestored(true);
  },[workspaceId]);
  useEffect(()=>{
    if(!result)return;
    const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;let jobId=result.jobId;
    setParsePercent(0);
    setProcessing({state:'processing',message:'文件已上传，正在读取处理状态…'});
    async function poll(){
      try{
        const response=await fetch(`/api/v1/jobs/${encodeURIComponent(jobId)}`,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]),cache:'no-store'});
        if(!response.ok)throw new Error();
        const job=(await response.json()).data;
        const status=processingState(job);
        if(controller.signal.aborted)return;
        setProcessing(status);
        setParsePercent(previous=>status.state==='ready'?100:Math.max(previous,processingPercent(job)));
        if(status.nextJobId)jobId=status.nextJobId;
        if(status.state==='processing')timer=setTimeout(()=>void poll(),800);
      }catch{if(!controller.signal.aborted)setProcessing({state:'failed',message:'暂时无法读取处理状态，文件不会因此重新上传。'});}
    }
    void poll();return()=>{controller.abort();clearTimeout(timer);};
  },[result]);
  const working=busy||processing?.state==='processing';
  useEffect(()=>{onBusyChange?.(working);},[working,onBusyChange]);
  useEffect(()=>{onReadyChange?.(!!detected&&detected.status!=='unknown');},[detected,onReadyChange]);
  async function reparse(){
    if(!result||retryActive.current)return;
    retryActive.current=true;setRetrying(true);setError('');retryKey.current ||= crypto.randomUUID();
    try{
      const next=await reparseWorkspaceFile({assetId:result.assetId,key:retryKey.current});
      checked.current='';setDetected(null);setProcessing({state:'processing',message:'正在重新读取文件…'});setParsePercent(0);setResult(next);retryKey.current='';
      if(resolvedId)try{createUploadRecoveryStore(sessionStorage).save(resolvedId,next);}catch{setError('重新解析已启动，请保留此页查看结果。');}
    }catch(cause){setError(cause instanceof Error?cause.message:'重新解析未完成，请重试。');}
    finally{retryActive.current=false;setRetrying(false);}
  }
  async function storeFile(selectedFile:File){
    if(!materialUploadEnabled)throw Error('已完成内容识别，文件读取服务暂未开放，请稍后重试。');
    await ensureSiteAiConsent();setStage('正在上传并读取文件…');setDetecting(false);
    const target=resolveWorkspace?await resolveWorkspace(selectedFile):workspaceId;
    if(!target)throw Error('暂时无法建立保存位置，请重试。');setResolvedId(target);
    if(resolveWorkspace){const url=new URL(window.location.href);url.searchParams.set('workspace',target);window.history.replaceState(null,'',url);}
    key.current ||= crypto.randomUUID();
    const uploaded=await uploadWorkspaceFile({workspaceId:target,file:selectedFile,mode:'unknown',key:key.current,onProgress:setProgress});
    setResult(uploaded);
    try{createUploadRecoveryStore(sessionStorage).save(target,uploaded);}catch{setError('文件已上传，请保留此页查看结果。');}
  }
  async function inspectFile(selectedFile:File){
    if(active.current)return;active.current=true;setBusy(true);setDetecting(true);setDetectionAttempt(n=>n+1);setError('');setStage('正在上传并由解析服务读取…');
    try{
      await storeFile(selectedFile);
    }catch(cause){setError(uploadErrorMessage(cause));}
    finally{active.current=false;setBusy(false);setDetecting(false);}
  }
  const classifyReadFile=useCallback(async()=>{
    if(!result||active.current)return;active.current=true;setBusy(true);setDetecting(true);setDetectionAttempt(n=>n+1);setError('');setStage('AI 正在判断页面内容并提取原题…');
    try{
      await ensureSiteAiConsent();const text=await readQuestionSource(result.documentVersionId);
      const next=await detectQuestionsWithAi(text);
      if(next.status==='material'&&processing?.state==='partial')throw Error('部分页面尚未读全，请重新解析，系统会继续识别。');
      if(next.status!=='unknown')setDetected(next);
      if(next.status==='unknown')throw Error('内容识别暂未完成，请重试。系统会继续判断，无需选择文件类型。');
    }catch(cause){setError(cause instanceof Error?cause.message:'内容识别未完成，请重试。');}
    finally{active.current=false;setBusy(false);setDetecting(false);}
  },[result,processing?.state]);
  useEffect(()=>{
    if(!result||!['ready','partial'].includes(processing?.state??'')||detected?.status==='material'||checked.current===result.documentVersionId)return;
    checked.current=result.documentVersionId;void classifyReadFile();
  },[result,processing?.state,detected?.status,classifyReadFile]);
  function choose(next?:File){
    if(working||retrying||!restored||!next)return;
    try{
      validateStudyFile(next);setProgress(0);checked.current='';setError('');setDetected(null);setReviewing(false);setProcessing(undefined);setResult(undefined);setFile(next);onFileChange?.(next);key.current='';retryKey.current='';void inspectFile(next);
    }catch(cause){setError(cause instanceof Error?cause.message:'文件格式无效');}
  }
  if(reviewing&&detected&&(file||detected.sourceText))return <ExistingQuestionReview initialImport={{file:detected.sourceText?new File([detected.sourceText],`${file?.name??'已读取原文'}.txt`):file!,data:detected}} onBack={()=>setReviewing(false)}/>;
  return <section className="upload-session" aria-label={uiText("上传资料")} aria-busy={working}>
    {file?<div className="study-dropzone compact-dropzone" onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();if(event.dataTransfer.files.length>1){setError('请一次选择一个文件');return;}choose(event.dataTransfer.files[0]);}}>
      <Icon name="file"/>
      <span className="selected-file">{file.name}</span><button type="button" className="study-text-link" disabled={working} onClick={()=>fileInput.current?.click()}>{uiText("更换文件")}</button>
      <input ref={fileInput} id="study-file" aria-label={uiText("选择资料文件")} type="file" accept={UPLOAD_ACCEPT} disabled={working||!restored} className="upload-file-input" onChange={event=>{choose(event.target.files?.[0]);event.target.value='';}}/>
    </div>:<label className="study-dropzone" htmlFor="study-file" onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();if(event.dataTransfer.files.length>1){setError('请一次选择一个文件');return;}choose(event.dataTransfer.files[0]);}}>
      <Icon name="upload"/>
      <span className="study-dropzone-title">{uiText("选择文件，或拖到这里")}</span><p>{uiText("文档最大 500MB，视频 512MB")}</p><p>{UPLOAD_FORMATS}</p>
      <input ref={fileInput} id="study-file" aria-label={uiText("选择资料文件")} type="file" accept={UPLOAD_ACCEPT} disabled={working||!restored} className="upload-file-input" onChange={event=>{choose(event.target.files?.[0]);event.target.value='';}}/>
    </label>}
    {!file&&!result&&workspaceId&&<PreviousUploadTask workspaceId={workspaceId}/>}
    {busy&&<div className="upload-feedback"><ProcessingProgress key={`inspection-${detectionAttempt}`} status={{state:'processing',message:detecting?stage:progress===100?'文件已传输，正在读取内容…':uiText('文件传输 {v0}%',{v0:progress})}} percent={detecting?5:Math.min(95,progress*.95)}/></div>}
    {!busy&&detected?.status==='found'&&<section className="upload-feedback detected-question-choice" aria-label={uiText("识别结果")}>
      <div className="detected-question-heading" role="status"><h2>{detected.reason==='ai_unavailable'?uiText("找到 {v0} 道待核对题", {v0: String(detected.questions.length)}):uiText("文件中找到 {v0} 道原题", {v0: String(detected.questions.length)})}</h2><p>{uiText("已保留原题内容，可查看题目后开始练习。")}</p>{detected.reason==='ai_unavailable'&&<p>{uiText("AI 识别未完成，请核对已有结果，或重新识别。")}</p>}</div>
      <div className="detected-question-primary"><button type="button" className="study-button" onClick={()=>setReviewing(true)}>{uiText("查看原题")}<Icon name="arrow"/></button><button type="button" className="study-text-link" disabled={working} onClick={()=>void(result?classifyReadFile():file?inspectFile(file):undefined)}>{uiText("重新用 AI 识别")}</button></div>
      {!!detected.sourceEvidence?.length&&<details className="upload-feedback"><summary>{uiText("查看识别依据")}</summary>{detected.sourceEvidence.map((evidence,index)=><blockquote key={index}><p>{evidence.stem}</p><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{evidence.quote}</p></blockquote>)}</details>}
    </section>}
    {!busy&&detected?.status==='material'&&<p role="status" className="upload-feedback">{uiText("已识别为学习资料。")}</p>}
    {error&&<div className="upload-feedback upload-error"><p role="alert">{uiText.error(error)}</p><button type="button" className="study-button" disabled={working} onClick={()=>void(result?classifyReadFile():file?inspectFile(file):undefined)}>{uiText("重试识别")}</button></div>}
    {result&&!busy&&<div className="upload-feedback"><ProcessingProgress key={result.jobId} status={processing?.state==='ready'?{...processing,message:'页面内容已读取。'}:processing} percent={parsePercent}/>{(processing?.state==='failed'||processing?.state==='partial')&&<button type="button" className="study-text-link" disabled={retrying||busy} onClick={()=>void reparse()}>{retrying?uiText("正在重新读取…"):uiText("重新解析")}</button>}{(processing?.state==='ready'||processing?.state==='partial')&&<Link className="study-text-link" href={`/source-review/${encodeURIComponent(result.documentVersionId)}`}>{uiText("查看原文")}<Icon name="arrow"/></Link>}</div>}
    {detected?.status==='material'&&result&&resolvedId&&generationEnabled&&processing?.state==='ready'&&<MaterialGenerationPanel key={result.documentVersionId} workspaceId={resolvedId} documentVersionId={result.documentVersionId}/>}
    {detected?.status==='material'&&result&&resolvedId&&generationEnabled&&flashcardsEnabled&&processing?.state==='ready'&&<MaterialFlashcardPanel key={`cards:${result.documentVersionId}`} workspaceId={resolvedId} documentVersionId={result.documentVersionId}/>}
  </section>;
}
