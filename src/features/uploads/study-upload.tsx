'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import {QuestionModeSelect} from '../learning/question-mode-select';
import {type QuestionMode} from '../learning/question-mode';
import {UPLOAD_PURPOSES,isUploadPurpose,uploadPurposeHref,type UploadPurpose,type UploadPreparationSettings} from './upload-purpose';
import React,{useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {useStudyLibrary,studyClient} from '../workspace/use-study-library';
import type {StudyCapabilities} from '../workspace/study-capabilities';
import {HomeTeacher} from '../tutoring/home-teacher';
import {resolveUploadTarget} from './upload-destination';
import {PageHeading} from '@/components/study/primitives';
import {Icon} from '@/components/study/icon';
import {UPLOAD_ACCEPT,validateStudyFile} from './file-policy';
import {uploadWorkspaceFile} from './client';
import {createUploadRecoveryStore,type UploadRecovery} from './recovery';
import {ensureSiteAiConsent} from '../ai/site-consent-browser';
import {preparationRequest} from '../learning/client';
import {needsParseRetry,retryPreparation} from '../learning/retry';
import {PreparationResult,preparationProgress} from '../learning/preparation-result';
import type {PreparationView} from '../learning/preparation';
import {processingState} from './processing';
import {WaitingRunner} from './waiting-runner';
import {DifficultySelect} from '../generation/difficulty-select';
import type {GenerationDifficulty} from '../generation/difficulty';
import {GenerationSettingsSelect} from '../learning/generation-intent-select';
import {generationOverview,type GenerationIntent} from '../learning/generation-intent';
import {DEFAULT_GENERATION_STRATEGY,type GenerationStrategy} from '../learning/generation-strategy';
export function StudyUpload({capabilities,requestedWorkspace,addMode=false,initialPurpose='material'}:{capabilities:StudyCapabilities;requestedWorkspace?:string;addMode?:boolean;initialPurpose?:UploadPurpose}){
 const uiText = useUiText();

 const [purpose,setPurpose]=useState<UploadPurpose>(initialPurpose);
 const {items,loading,error:libraryError}=useStudyLibrary(capabilities.library);
 const [questionMode,setQuestionMode]=useState<QuestionMode>('auto');
 const [difficulty,setDifficulty]=useState<GenerationDifficulty>(3);
 const [strategy,setStrategy]=useState<GenerationStrategy>(DEFAULT_GENERATION_STRATEGY);
 const [intent,setIntent]=useState<GenerationIntent>('round'),[count,setCount]=useState(10);
 const [workspace,setWorkspace]=useState(addMode?undefined:requestedWorkspace),[uploaded,setUploaded]=useState<UploadRecovery>(),[value,setValue]=useState<PreparationView>();
 const [filename,setFilename]=useState(''),[busy,setBusy]=useState(false),[percent,setPercent]=useState(0),[error,setError]=useState(''),[refresh,setRefresh]=useState(0),[settings,setSettings]=useState(false);
 const input=useRef<HTMLInputElement>(null),active=useRef(false),fileKey=useRef(''),createKey=useRef(''),lastFile=useRef(''),mounted=useRef(false);
 const [parseFailure,setParseFailure]=useState(false);
 const [uploadStage,setUploadStage]=useState('正在准备上传…');
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{if(addMode)return;try{const store=createUploadRecoveryStore(sessionStorage);if(!requestedWorkspace){const previous=store.readActive(initialPurpose);if(previous)store.clearActive(previous.workspaceId);return;}const saved=store.read(requestedWorkspace);if(saved){setWorkspace(requestedWorkspace);setUploaded(saved);setPurpose(saved.preparation?.documentKind??initialPurpose);}}catch{setError('这份上传记录未能恢复，可从“学习记录”继续。');}},[requestedWorkspace,addMode,initialPurpose]);
 useEffect(()=>{
  if(!workspace||busy)return;const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
  async function poll(){try{
   if(uploaded&&!value)await preparationRequest(workspace!,undefined,{documentVersionId:uploaded.documentVersionId,...uploaded.preparation},controller.signal);
   const next=await preparationRequest(workspace!,uploaded?.documentVersionId,undefined,controller.signal);if(controller.signal.aborted)return;
   const resumable=['waiting','running'].includes(next.state);
   if(!resumable)try{createUploadRecoveryStore(sessionStorage).clearActive(workspace!);}catch{/* Durable learning records remain available. */}
   setValue(next);if(isUploadPurpose(next.documentKind))setPurpose(next.documentKind);setFilename(next.filename);setError('');
   if(next.readable)setParseFailure(false);
   if(uploaded&&!next.readable&&(next.state==='waiting'||needsParseRetry(next))){
    let jobId=uploaded.jobId;for(let step=0;step<2;step++){const r=await fetch(`/api/v1/jobs/${jobId}`,{signal:controller.signal,cache:'no-store'});if(!r.ok)break;const status=processingState((await r.json()).data);if(['failed','partial'].includes(status.state)){setParseFailure(true);setError(status.message);break;}if(!status.nextJobId)break;jobId=status.nextJobId;}
   }
   if(['waiting','running'].includes(next.state))timer=setTimeout(()=>void poll(),2000);
  }catch(cause){if(controller.signal.aborted)return;
   const status=cause&&typeof cause==='object'&&'status' in cause?Number(cause.status):undefined;
   if(status===404||status===410){try{createUploadRecoveryStore(sessionStorage).clear(workspace!);}catch{/* The missing server task is still authoritative. */}setUploaded(undefined);setValue(undefined);setFilename('');setWorkspace(undefined);setError('这份上传记录已失效，请重新选择文件。');return;}
   const timedOut=cause&&typeof cause==='object'&&'name' in cause&&cause.name==='TimeoutError';
   setError(timedOut?'连接超时，处理进度会自动保存。':'暂时无法读取处理状态，进度已保存。');}}
  void poll();return()=>{controller.abort();clearTimeout(timer);};
  // The scope is captured for this processing session, not reset by each status update.
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[workspace,uploaded,refresh,busy]);
 useEffect(()=>{const update=()=>setRefresh(n=>n+1);window.addEventListener('sushua:learning-updated',update);return()=>window.removeEventListener('sushua:learning-updated',update);},[]);
 async function choose(file?:File){
  if(!file||active.current)return;
  try{validateStudyFile(file);}catch(e){setError(e instanceof Error?e.message:'文件无效');return;}
  const signature=`${purpose}:${file.name}:${file.size}:${file.lastModified}`;if(lastFile.current!==signature){fileKey.current='';createKey.current='';lastFile.current=signature;}active.current=true;setBusy(true);setError('');setFilename(file.name);setValue(undefined);setUploaded(undefined);setPercent(0);setParseFailure(false);setUploadStage('正在准备资料…');
  try{
   await ensureSiteAiConsent();
   if(!requestedWorkspace){setUploadStage('正在创建学习内容…');createKey.current ||=crypto.randomUUID();}
   const target=await resolveUploadTarget(requestedWorkspace,file.name,createKey.current,studyClient.create);
   fileKey.current ||=crypto.randomUUID();setUploadStage('正在传输文件…');const transport=await uploadWorkspaceFile({workspaceId:target,file,mode:UPLOAD_PURPOSES[purpose].uploadMode,key:fileKey.current,onProgress:setPercent});
   const preparation:UploadPreparationSettings=purpose==='questions'?{documentKind:purpose,intent:'coverage'}:{documentKind:purpose,difficulty,strategy,intent,questionMode,...(intent==='count'?{count}:{})};
   const result={...transport,preparation};
   try{createUploadRecoveryStore(sessionStorage).save(target,result);}catch{/* The durable task remains recoverable through its workspace. */}
   const prepared=await preparationRequest(target,undefined,{documentVersionId:result.documentVersionId,...preparation});
   window.dispatchEvent(new window.Event('study-library-changed'));
   if(mounted.current){setWorkspace(target);setUploaded(result);setValue(prepared);const url=new URL(window.location.href);url.searchParams.set('workspace',target);url.searchParams.delete('action');url.searchParams.set('mode',purpose);window.history.replaceState(null,'',url);}
  }catch(cause){setError(cause instanceof Error?cause.message:'上传未完成，请重试');}
  finally{active.current=false;setBusy(false);}
 }
 function another(){setUploaded(undefined);setValue(undefined);setWorkspace(undefined);setFilename('');setError('');fileKey.current='';createKey.current='';window.history.replaceState(null,'',uploadPurposeHref(purpose));input.current?.click();}
 async function retry(){
  const document=uploaded?.documentVersionId??value?.documentVersionId;if(!workspace||!document)return;
  if(active.current)return;active.current=true;setError('');
  try{const next=await retryPreparation({workspaceId:workspace,documentVersionId:document,parseFailed:needsParseRetry(value,parseFailure),upload:uploaded,assetId:value?.assetId,...(value&&isUploadPurpose(value.documentKind)?{preparation:{documentKind:value.documentKind,difficulty:value.difficulty,questionMode:value.questionMode,strategy:value.generationStrategy,intent:value.generationIntent,...(value.generationIntent==='count'?{count:value.requestedCount}:{})}}:{})});
   if(next){createUploadRecoveryStore(sessionStorage).save(workspace,next);setUploaded(next);}setValue(previous=>previous?.readyCount?{...previous,state:'running',errorCode:null}:undefined);setParseFailure(false);setRefresh(n=>n+1);
  }catch(cause){setError(cause instanceof Error?cause.message:'暂时无法重试');}finally{active.current=false;}

 }
 function changePurpose(next:UploadPurpose){if(busy||uploaded||value)return;setPurpose(next);setFilename('');setError('');fileKey.current='';createKey.current='';const url=new URL(window.location.href);url.searchParams.set('mode',next);window.history.replaceState(null,'',url);}
 const entry=UPLOAD_PURPOSES[purpose];
 const processing=value&&['waiting','running'].includes(value.state)?preparationProgress(value,uiText):undefined;
 const originalAvailable=value?.documentKind==='questions'&&!!value.originalInventory?.length;
 const waitingVisible=!!filename&&(busy||!!uploaded||!!value)&&!originalAvailable;
 const readyCount=value?.readyCount??0;
 const waitingMessage=value?.errorCode==='original_questions_not_found'?uiText('未提取到原题'):error?(readyCount?uiText('已有 {count} 道题可以练习',{count:readyCount}):uiText(parseFailure?'资料解析遇到问题，进度已保留':'暂时无法读取处理状态')):
  busy?uiText(percent===100?'文件已传输，正在连接整理任务…':uploadStage):value?['waiting','running'].includes(value.state)?readyCount?uiText('已有 {count} 道题可以练习',{count:readyCount}):processing?.status.message??uiText(purpose==='questions'?'正在提取原题':'正在生成练习题'):value.state==='complete'?purpose==='questions'?uiText('已提取 {count} 道原题',{count:value.originalInventory?.filter(q=>q.state!=='failed').length??readyCount}):uiText('已生成 {count} 道练习题',{count:readyCount}):value.state==='partial'&&readyCount?purpose==='questions'?uiText('已有 {count} 道原题可以练习',{count:readyCount}):uiText('已生成 {count} 道练习题',{count:readyCount}):uiText(value.state==='paused'?'整理已暂停':'本次整理未完成'):uiText('文件已保存，正在连接整理任务…');
 const waitingState:'processing'|'complete'|'partial'|'failed'=error?(readyCount?'partial':'failed'):value?.state==='complete'?'complete':value?.state==='partial'?'partial':value&&['failed','paused'].includes(value.state)?'failed':'processing';
 const reconnect=()=>{if(parseFailure)void retry();else if(uploaded||value)setRefresh(n=>n+1);else input.current?.click();};
 const disabled=busy||loading||!capabilities.library||!capabilities.uploads||!capabilities.generation;
 const stage=value&&value.readyCount>0?2:uploaded||busy?1:0;
 const requestedTitle=requestedWorkspace?items.find(item=>item.id===requestedWorkspace)?.title:undefined;
 return <main className="study-shell upload-redesign"><div className="upload-topline"><Link href="/workspaces" className="study-secondary-link">{uiText("学习记录 / 上传资料")}</Link>
  <ol className="preparation-steps" aria-label={uiText("学习资料流程")}>{['上传资料','整理内容','准备就绪'].map((step,i)=><li key={step} aria-current={stage===i?'step':undefined} data-complete={i<stage}><span>{i<stage?<Icon name="check"/>:i+1}</span>{uiText(step)}</li>)}</ol></div>
  <PageHeading title={uiText(entry.title)}><HomeTeacher/></PageHeading>
  <p className="upload-purpose-description">{uiText(entry.description)}</p>
  <section className={`upload-workspace${waitingVisible?' upload-workspace-waiting':''}`} aria-label={uiText("上传学习资料")} aria-busy={busy}>
   {requestedWorkspace&&!filename&&<div className="upload-target-note"><Icon name="book"/><div><strong>{uiText("添加到“")}{requestedTitle??uiText("当前学习内容")}”</strong><p>{uiText("新资料会与原有内容一起整理。")}</p></div></div>}
   {!waitingVisible&&!uploaded&&!value&&<fieldset className="upload-purpose-switch" disabled={busy}><legend className="sr-only">{uiText("本次处理用途")}</legend>{(['material','questions'] as const).map(mode=><label key={mode}><input type="radio" name="upload-purpose" value={mode} checked={purpose===mode} onChange={()=>changePurpose(mode)}/>{uiText(UPLOAD_PURPOSES[mode].title)}</label>)}</fieldset>}
   <input ref={input} type="file" accept={UPLOAD_ACCEPT} aria-label={uiText("选择资料文件")} className="upload-file-input" disabled={disabled} onChange={e=>{void choose(e.target.files?.[0]);e.target.value='';}}/>
   {filename&&!waitingVisible?<div className="preparation-file"><Icon name="file"/><div><strong>{filename}</strong><p>{value?.pageCount?uiText("{v0} 页 · ", {v0: String(value.pageCount)}):''}{items.find(i=>i.id===workspace)?.visibility==='public'?uiText("已发布到题库广场"):uiText("仅自己可见")}</p></div><button type="button" className="study-text-link" disabled={busy} onClick={another}>{uiText("上传另一份")}</button></div>:!filename?<button type="button" className="new-upload-dropzone" disabled={disabled} onClick={()=>input.current?.click()} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();if(disabled)return;if(e.dataTransfer.files.length!==1){setError('请一次选择一个文件');return;}void choose(e.dataTransfer.files[0]);}}><Icon name="upload"/><strong>{uiText("选择文件上传")}</strong><span className="upload-drop-hint">{uiText("或将文件拖到这里")}</span></button>:null}
   {filename.toLowerCase().endsWith('.mp4')&&<p className="upload-save-note">{uiText("仅分析视频中的音频，题目来源可定位到对应时间。")}</p>}
   {!filename&&<details className="upload-format-help"><summary>{uiText("支持哪些格式")}</summary><p>{uiText("文档：PDF、DOC、DOCX、PPT、PPTX、XLS、XLSX、TXT、MD")}</p><p>{uiText("Office 文档最大 200MB，其他文档和图片最大 500MB。")}</p><p>{uiText("图片：JPG、PNG、WebP、BMP、TIFF")}</p><p>{uiText("录音：MP3、WAV、M4A，最大 512MB")}</p><p>{uiText("视频：MP4，最大 512MB，最长 4 小时，仅分析视频中的音频。")}</p></details>}
   {purpose==='material'&&!filename&&<details className="upload-settings" open={settings} onToggle={e=>setSettings(e.currentTarget.open)}><summary><span>{uiText("出题设置")}</span><span className="upload-settings-overview">{generationOverview(strategy,intent,count,difficulty,questionMode,uiText)}</span><Icon name="chevron"/></summary><div className="upload-settings-body"><div className="upload-intent-group"><QuestionModeSelect value={questionMode} onChange={setQuestionMode} disabled={disabled}/><GenerationSettingsSelect strategy={strategy} intent={intent} count={count} onStrategyChange={setStrategy} onIntentChange={setIntent} onCountChange={setCount} disabled={busy}/></div><div className="upload-difficulty-group"><DifficultySelect value={difficulty} onChange={setDifficulty} disabled={busy}/></div></div></details>}
   {waitingVisible&&value?.errorCode!=='original_questions_not_found'?<WaitingRunner filename={filename} message={waitingMessage} state={waitingState} readyCount={readyCount} learnHref={readyCount?value?.learnHref:undefined} onRetry={reconnect} retryLabel={parseFailure?'重新解析':'重新连接'} onChooseAnother={another}/>:null}
   {value&&!busy&&(value.documentKind==='questions'||!['waiting','running'].includes(value.state))?<div className={originalAvailable?'upload-original-results':'waiting-runner-details'} data-ready={value.readyCount>0}><PreparationResult value={value} hideProgress onRetry={()=>void retry()} onChooseAnother={another} onPurposeChanged={next=>{setValue(next);setPurpose('material');setRefresh(n=>n+1);const url=new URL(window.location.href);url.searchParams.set('mode','material');window.history.replaceState(null,'',url);}}/></div>:null}
   {((error&&!readyCount&&!waitingVisible)||libraryError)&&<div className="upload-inline-error" role="alert"><p>{uiText.error((error&&!readyCount?error:'')||libraryError)}</p><button type="button" className="study-text-link" onClick={reconnect}>{parseFailure?uiText("重新解析"):uploaded||value?uiText("重新连接"):uiText("重新选择文件")}</button></div>}
   {!capabilities.generation&&<p role="status" className="upload-inline-error">{uiText("资料整理服务暂未开放，请稍后再试。")}</p>}
  </section>
 </main>;
}
