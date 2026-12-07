'use client';
import {currentOutputLocale, localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import {trackLearningEvent} from '@/features/analytics/tracker';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {ChevronDown,ChevronRight,Folder,FileText,ArrowLeft,RefreshCw} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {QuarkLoginDialog} from './quark-login-dialog';
import {DriveLoginDialog} from './drive-login-dialog';
import type {DriveProvider} from './cloud-drive-link';
import {driveSettings,driveSubmissionContent} from './drive-contract';
import {ensureSiteAiConsent} from '../ai/site-consent-browser';
import {ImportSettings} from './import-fields';
import {MaterialImportResult} from './import-result';
import {PreparationResult} from '../learning/preparation-result';
import {retryPreparation} from '../learning/retry';
import {reparseWorkspaceFile} from './client';
import {preparationRequest} from '../learning/client';
import {courseRequest} from '../courses/client';
import {NoteSettingsPanel} from '../courses/note-settings-panel';
import {DEFAULT_NOTE_SETTINGS} from '../courses/progressive-model';
import {isAudioMedia} from './file-policy';
import {validateStudyFile} from './file-policy';
import type {DriveDirectoryView,DriveImportView,DriveSubmission} from './drive-contract';
import type {UploadPreparationSettings,UploadPurpose} from './upload-purpose';

export type DriveImportOptions={settings:UploadPreparationSettings;onSettings:(s:UploadPreparationSettings)=>void;onPurpose:(p:UploadPurpose)=>void;enhancedRecognition?:boolean;onEnhancedRecognition?:(v:boolean)=>void};
export type DriveStatus={enabled:boolean;connected:boolean;label?:string;learnerId:string;provider?:DriveProvider;requiresConnection?:boolean;loginMethod?:'mobile'|'qr'|'oauth'|null;nativeOAuthEnabled?:boolean};
const size=(bytes:number)=>bytes>=1048576?`${(bytes/1048576).toFixed(1)} MB`:`${Math.max(1,Math.ceil(bytes/1024))} KB`;
type PathItem={id:string;name:string};
type PendingDriveSubmission=DriveSubmission;
export function CloudDriveBrowser({url,status,onStatus,courseId,resolveCourse,onImported,options,onBusyChange,shareKey,onCodeRequired,onSourceTitle}:{url:string;shareKey:string;status:DriveStatus;onStatus:(s:DriveStatus)=>void;courseId?:string;resolveCourse?:()=>Promise<string>;onImported?:()=>void;options?:DriveImportOptions;onBusyChange?:(v:boolean)=>void;onCodeRequired?:(invalid:boolean)=>void;onSourceTitle?:(title:string)=>void}){
 const uiText = useUiText();

 const [directory,setDirectory]=useState<DriveDirectoryView>(),[path,setPath]=useState<PathItem[]>([{id:'0',name:'分享文件'}]),[page,setPage]=useState(1),[selected,setSelected]=useState<string[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[code,setCode]=useState(''),[dialog,setDialog]=useState(false),[files,setFiles]=useState<DriveImportView[]>([]),[revision,setRevision]=useState(0),[localSettings,setLocalSettings]=useState<UploadPreparationSettings>({documentKind:'material',intent:'round'});
 const pendingImport=useRef(false),autoSelected=useRef(false),pendingSubmission=useRef<PendingDriveSubmission|undefined>(undefined);
 const provider=status.provider??'quark';
 const [resumeImport,setResumeImport]=useState(false);
 const active=useRef(false),key=useRef(''),loaded=useRef(false),scope=useRef(status.learnerId),statusRef=useRef(status);statusRef.current=status;
 const [allFolder,setAllFolder]=useState<string>(),[progressError,setProgressError]=useState(''),[submitting,setSubmitting]=useState(false);
 const storageKey=`sushua.drive:${status.learnerId}:${shareKey}`;
 const settings=pendingSubmission.current?.settings??options?.settings??localSettings;
 const configure=options?.onSettings??setLocalSettings;
 const request=useCallback(async<T,>(resource:string,body?:unknown,requestKey?:string,signal?:AbortSignal):Promise<T>=>{
  const query=provider==='quark'?'':(resource.includes('?')?'&':'?')+'provider='+provider;
  const response=await fetch(`/api/v1/drive/${resource}${query}`,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',signal,headers:{'content-type':'application/json','x-expected-learner-id':scope.current,...(requestKey?{'idempotency-key':requestKey}:{})},body:body===undefined?undefined:JSON.stringify(body)});const result=await response.json();if(!response.ok)throw Object.assign(Error(result.error?.message??'读取未完成，请重试。'),{code:result.error?.code,status:response.status});return result.data;
 },[provider]);
 function failure(error:unknown){
  const reason=(error as {code?:string})?.code;
  setCode(reason??'');
  if(onCodeRequired&&['drive_code_required','drive_code_invalid'].includes(reason??'')){setError('');onCodeRequired(reason==='drive_code_invalid');return;}
  if(reason==='drive_login_expired'||reason==='drive_access_denied'&&!statusRef.current.connected&&statusRef.current.loginMethod){
   const updated={...statusRef.current,connected:false};statusRef.current=updated;onStatus(updated);
   if(updated.loginMethod!==null){connect();return;}
  }
  const transient=error instanceof Error&&(['TimeoutError','AbortError','TypeError'].includes(error.name)||/signal timed out|fetch failed|failed to fetch/i.test(error.message));
  setError(transient?'连接暂未完成，请刷新进度后重试。':error instanceof Error?error.message:'暂时无法读取，请重试。');
 }
 async function reparse(assetId:string){const savedKey=`sushua.drive-reparse:${scope.current}:${assetId}`;let requestKey:string;try{requestKey=sessionStorage.getItem(savedKey)??crypto.randomUUID();sessionStorage.setItem(savedKey,requestKey);}catch{requestKey=`drive-reparse:${assetId}`;}const result=await reparseWorkspaceFile({assetId,key:requestKey});try{sessionStorage.removeItem(savedKey);}catch{}return result;}
 useEffect(()=>{onBusyChange?.(busy);return()=>onBusyChange?.(false);},[busy,onBusyChange]);
 async function browse(parentId='0',nextPage=1,nextPath:PathItem[]=[{id:'0',name:'分享文件'}],restoreId?:string){
  if(active.current)return;active.current=true;setBusy(true);setError('');setCode('');
  try{const sid=restoreId??directory?.snapshotId;const d=await request<DriveDirectoryView>('browse',sid?{snapshotId:sid,parentId,page:nextPage}:{url,parentId,page:nextPage});setDirectory(d);setPath(nextPath);setPage(nextPage);setAllFolder(undefined);if(parentId==='0'&&nextPage===1)onSourceTitle?.(d.entries.length===1&&!d.entries[0].folder?d.entries[0].name.replace(/\.[^.]+$/,''):d.title);if(!autoSelected.current&&parentId==='0'&&nextPage===1){autoSelected.current=true;if(!d.hasMore&&d.entries.length===1&&!d.entries[0].folder&&!d.entries[0].unavailable)setSelected([d.entries[0].id]);}return true;}catch(e){failure(e);return false;}finally{active.current=false;setBusy(false);}
 }
 useEffect(()=>{
  if(loaded.current)return;loaded.current=true;
  try{const saved=JSON.parse(sessionStorage.getItem(storageKey)??'null');if(saved?.url===url&&saved.snapshotId){autoSelected.current=true;if(saved.settings){const restored=driveSettings(saved.settings);configure(restored);options?.onPurpose(restored.documentKind);}if(typeof saved.enhancedRecognition==='boolean')options?.onEnhancedRecognition?.(saved.enhancedRecognition);if(saved.submission?.snapshotId===saved.snapshotId&&Array.isArray(saved.submission.fileIds))pendingSubmission.current=saved.submission;setSelected(Array.isArray(saved.selected)?saved.selected:[]);key.current=typeof saved.key==='string'?saved.key:'';void browse(saved.path?.at(-1)?.id??'0',saved.page??1,saved.path??[{id:'0',name:'分享文件'}],saved.snapshotId);return;}}catch{/* A bad local draft never changes server selections. */}
  void browse();
  // Restore once for this learner/share; ordinary tab switches keep the component mounted.
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[storageKey]);
 useEffect(()=>{if(!directory)return;try{sessionStorage.setItem(storageKey,JSON.stringify({url,snapshotId:directory.snapshotId,path,page,selected,key:key.current,settings,enhancedRecognition:options?.enhancedRecognition===true,submission:pendingSubmission.current}));}catch{/* Server tasks survive a full browser restart. */}},[directory,path,page,selected,storageKey,url,settings,options?.enhancedRecognition]);
 useEffect(()=>{
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
  async function poll(){try{const values=await request<DriveImportView[]>(`imports${courseId?`?workspace=${encodeURIComponent(courseId)}`:''}`,undefined,undefined,controller.signal);if(controller.signal.aborted)return;setFiles(values);setProgressError('');setError(current=>/signal timed out|fetch failed|failed to fetch|连接暂未完成/i.test(current)?'':current);if(values.some(f=>['waiting','queued','saving','saved'].includes(f.state)||f.state==='complete'&&f.parseStatus!=='failed'&&(!f.preparation&&(!f.sessionId||['active','finishing'].includes(f.sessionState??''))||f.preparation&&['waiting','running'].includes(f.preparation.state))))timer=setTimeout(()=>void poll(),4000);}catch(e){if(!controller.signal.aborted){setProgressError(e instanceof Error?e.message:'暂时无法读取进度。');if(!['learner_changed','login_required'].includes((e as {code?:string}).code??''))timer=setTimeout(()=>void poll(),15000);}}}
  void poll();return()=>{controller.abort();clearTimeout(timer);};
 },[courseId,revision,request]);
 function connect(){
  setCode('');
  const native=(window as Window&{webkit?:{messageHandlers?:{driveAuth?:unknown}}}).webkit?.messageHandlers?.driveAuth;
  if(statusRef.current.loginMethod===null||native&&statusRef.current.loginMethod==='oauth'&&!statusRef.current.nativeOAuthEnabled){setError('此网盘的连接服务尚未配置，请选择已有文件。');return;}
  setError('');setDialog(true);
 }
 async function disconnect(){if(active.current)return;active.current=true;setBusy(true);try{await request('disconnect',{});onStatus({...status,connected:false,label:undefined});setDialog(false);}catch(e){failure(e);}finally{active.current=false;setBusy(false);}}
 async function submit(){
  if(!directory||!selected.length||active.current)return;
  if(!statusRef.current.connected&&statusRef.current.requiresConnection!==false){pendingImport.current=true;connect();return;}
  active.current=true;setSubmitting(true);setBusy(true);setError('');
  const acknowledge=()=>{pendingSubmission.current=undefined;setSelected([]);setAllFolder(undefined);key.current='';setRevision(value=>value+1);onImported?.();};
  const readReceipt=async()=>{
   const receipt=await request<{ids:string[];inputHash?:string}>('imports?request='+encodeURIComponent(key.current));
   if(!Array.isArray(receipt?.ids)||!receipt.ids.length||!receipt.inputHash||!pendingSubmission.current)return false;
   const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(driveSubmissionContent(pendingSubmission.current)));
   const hash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
   if(hash!==receipt.inputHash)throw Object.assign(Error('这次提交的内容已变化，请重新选择后导入。'),{code:'idempotency_conflict',status:409});
   return true;
  };
  try{
   if(!await ensureSiteAiConsent())return;
   if(pendingSubmission.current&&key.current&&await readReceipt()){acknowledge();return;}
   const workspace=pendingSubmission.current?.workspaceId??courseId??await resolveCourse?.();
   if(!workspace)throw Error('请先选择课程。');
   key.current||=crypto.randomUUID();
   const body=pendingSubmission.current??{snapshotId:directory.snapshotId,fileIds:[...selected],workspaceId:workspace,settings:{...structuredClone(settings),outputLocale:settings.outputLocale??currentOutputLocale()},enhancedRecognition:options?.enhancedRecognition===true};
   pendingSubmission.current=body;
   try{sessionStorage.setItem(storageKey,JSON.stringify({url,snapshotId:directory.snapshotId,path,page,selected:body.fileIds,key:key.current,settings:body.settings,enhancedRecognition:body.enhancedRecognition,submission:body}));}catch{}
   await request('imports',body,key.current);
   trackLearningEvent('core_task_started','drive:'+key.current);
   acknowledge();
  }catch(error){
   const reason=(error as {code?:string})?.code,statusCode=(error as {status?:number})?.status;
   if(reason==='drive_login_expired'){const updated={...statusRef.current,connected:false};statusRef.current=updated;onStatus(updated);pendingImport.current=true;connect();}
   else{
    if(pendingSubmission.current&&key.current){
     try{if(await readReceipt()){acknowledge();return;}}catch{/* Preserve the frozen request when confirmation is unavailable. */}
     if(statusCode&&statusCode<500){pendingSubmission.current=undefined;key.current='';}
    }
    failure(error);
   }
  }finally{active.current=false;setBusy(false);setSubmitting(false);}
 }
 useEffect(()=>{if(!resumeImport||!status.connected||busy)return;setResumeImport(false);void submit();
  // Resume the user's pending action once; submit freezes its existing selection/settings.
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[resumeImport,status.connected,busy]);
 async function retry(file:DriveImportView){if(active.current)return;active.current=true;setBusy(true);setError('');try{if(file.state==='failed'||file.state==='cancelled')await request('retry',{id:file.id});if(file.preparation)await retryPreparation({workspaceId:file.workspaceId,documentVersionId:file.preparation.documentVersionId,assetId:file.preparation.assetId,parseFailed:['parse','scan'].includes(file.preparation.failureStage??'')},{reparse:({assetId})=>reparse(assetId),prepare:preparationRequest});else if(file.sessionId&&file.parseStatus==='failed'&&file.assetId)await reparse(file.assetId);else if(file.sessionId)await courseRequest(file.workspaceId,`sessions/${file.sessionId}`,{action:'retry'});else if(file.state!=='failed'&&file.state!=='cancelled')await request('retry',{id:file.id});setRevision(n=>n+1);}catch(e){failure(e);}finally{active.current=false;setBusy(false);setRevision(n=>n+1);}}
 async function connectedDrive(result:{label?:string}){
  const updated={...statusRef.current,connected:true,label:result.label};statusRef.current=updated;onStatus(updated);setDialog(false);setError('');
  const refreshed=await browse(path.at(-1)!.id,page,path),resume=pendingImport.current;pendingImport.current=false;
  if(resume&&refreshed)setResumeImport(true);
 }
 function closeLogin(open:boolean){setDialog(open);if(!open){pendingImport.current=false;setResumeImport(false);}}
 const available=directory?.entries.filter(f=>!f.folder&&!f.unavailable)??[];
 const parentId=path.at(-1)!.id,all=allFolder===parentId||!directory?.hasMore&&available.length>0&&available.every(file=>selected.includes(file.id));
 async function selectDirectory(){if(!directory||active.current)return;active.current=true;setBusy(true);setError('');try{const ids:string[]=[];for(let n=1;n<=11;n++){const d=await request<DriveDirectoryView>('browse',{snapshotId:directory.snapshotId,parentId,page:n});ids.push(...d.entries.filter(f=>!f.folder&&!f.unavailable).map(f=>f.id));if(ids.length>1000)throw Error('当前目录文件较多，请分批选择，每次最多 1000 个。');if(!d.hasMore)break;if(n===11)throw Error('当前目录文件较多，请分批选择。');}const next=all?selected.filter(id=>!ids.includes(id)):[...new Set([...selected,...ids])];if(next.length>1000)throw Error('每批最多选择 1000 个文件。');key.current='';setSelected(next);setAllFolder(all?undefined:parentId);}catch(e){failure(e);}finally{active.current=false;setBusy(false);}}
 const editingLocked=busy||!!pendingSubmission.current;
 const selectedEntries=directory?.entries.filter(e=>selected.includes(e.id))??[];
 const audioOnly=selected.length>0&&selectedEntries.length===selected.length&&selectedEntries.every(f=>{try{return isAudioMedia(validateStudyFile({name:f.name,size:f.unknownSize?1:f.size,type:''}));}catch{return false;}});
 const toggle=(ids:string[])=>{if(ids.length>1000){setError('每批最多选择 1000 个文件。');return;}setSelected(ids);setAllFolder(undefined);key.current='';};
 return <div className="drive-browser">
  {status.connected&&<div className="drive-connection"><span>{status.label}<Button variant="ghost" size="sm" disabled={busy} onClick={()=>void disconnect()}>{uiText("断开连接")}</Button></span></div>}
  {!directory?<Button disabled={busy} onClick={()=>void browse()}>{busy?uiText("正在读取分享…"):uiText("重新读取分享")}</Button>:<>
   <section className="drive-directory" aria-label={uiText("分享文件")}><div className="drive-directory-toolbar"><div className="drive-breadcrumb"><Button variant="ghost" size="icon" aria-label={uiText("上一级目录")} disabled={editingLocked||path.length===1} onClick={()=>void browse(path.at(-2)!.id,1,path.slice(0,-1))}><ArrowLeft size={17}/></Button><span title={path.map(p=>p.id==='0'?uiText('分享文件'):p.name).join(' / ')}>{path.length===1?uiText('分享文件'):path.at(-1)?.name}</span></div><Button variant="ghost" size="icon" aria-label={uiText("刷新目录")} disabled={editingLocked} onClick={()=>void browse(path.at(-1)!.id,page,path)}><RefreshCw size={16}/></Button></div>
   <label className="drive-select-all"><input type="checkbox" checked={all} disabled={editingLocked||!available.length} onChange={()=>void selectDirectory()}/><span>{uiText("全选当前目录可导入文件")}</span></label>
   <ul className="drive-files">{directory.entries.map(file=><li key={file.id}>{file.folder?<button type="button" disabled={editingLocked} onClick={()=>void browse(file.id,1,[...path,{id:file.id,name:file.name}])}><Folder size={20}/><span>{file.name}</span><ChevronRight size={16}/></button>:<label data-disabled={!!file.unavailable} data-selected={selected.includes(file.id)}><input type="checkbox" checked={selected.includes(file.id)} disabled={editingLocked||!!file.unavailable} onChange={()=>toggle(selected.includes(file.id)?selected.filter(id=>id!==file.id):[...selected,file.id])}/><span className="drive-file-icon"><FileText size={19}/></span><span className="drive-file-name">{file.name}<small>{file.unavailable?file.name.toLowerCase().match(/\.(zip|rar|7z|tar|gz)$/)?uiText("暂不支持压缩包"):uiText.error(file.unavailable):file.unknownSize?uiText("大小待获取"):size(file.size)}</small></span></label>}</li>)}</ul>
   {!directory.entries.length&&<p className="drive-caption">{uiText("此目录没有文件。")}</p>}
   {(page>1||directory.hasMore)&&<div className="drive-pagination"><Button variant="ghost" disabled={editingLocked||page===1} onClick={()=>void browse(path.at(-1)!.id,page-1,path)}>{uiText("上一页")}</Button><span>{page}</span><Button variant="ghost" disabled={editingLocked||!directory.hasMore} onClick={()=>void browse(path.at(-1)!.id,page+1,path)}>{uiText("下一页")}</Button></div>}</section>
   <details className="drive-settings"><summary><strong>{uiText('整理设置')}</strong><span>{settings.documentKind==='questions'?uiText('提取已有题目'):[settings.generateQuestions!==false?uiText('练习题'):'',settings.generateNotes?uiText('总结笔记'):''].filter(Boolean).join(' · ')}</span><ChevronDown size={16} aria-hidden="true"/></summary>
    <ImportSettings purpose={settings.documentKind} settings={settings} disabled={editingLocked} onPurpose={p=>{options?.onPurpose(p);if(!options)setLocalSettings({...settings,documentKind:p});}} onSettings={configure} enhancedRecognition={options?.enhancedRecognition} onEnhancedRecognition={audioOnly?undefined:options?.onEnhancedRecognition} documentOutputs={!audioOnly}/>
    {audioOnly&&<fieldset disabled={editingLocked}><NoteSettingsPanel courseId="" initial={settings.noteSettings??DEFAULT_NOTE_SETTINGS} onChange={noteSettings=>configure({...settings,noteSettings})}/></fieldset>}
   </details>
   <div className="drive-submit"><span>{selected.length?uiText("已选 {v0} 个文件", {v0: selected.length}):uiText("选择要导入的文件")}{selected.length>0&&provider==='quark'&&<small>{uiText("需要转存时，保存至你的夸克「速刷导入」文件夹。")}</small>}</span><Button disabled={busy||!selected.length} onClick={()=>void submit()}>{submitting?uiText("正在提交…"):uiText("导入")}</Button></div>
  </>}
  {error&&<div role="alert" className="drive-error">{uiText.error(error)}{code==='drive_snapshot_expired'&&<Button variant="ghost" onClick={()=>{pendingSubmission.current=undefined;setDirectory(undefined);setSelected([]);setAllFolder(undefined);key.current='';void browse('0',1,[{id:'0',name:'分享文件'}],'');}}>{uiText("重新读取")}</Button>}</div>}
  {progressError&&<div role="alert" className="drive-error">{uiText.error(progressError)}<Button variant="ghost" onClick={()=>setRevision(n=>n+1)}>{uiText("刷新进度")}</Button></div>}
  {files.length>0&&<section className="drive-results" aria-label={uiText("网盘导入进度")}><h2>{uiText("导入记录")}</h2><div className="drive-results-list">{files.map(f=>{
   const original=f.documentVersionId?<a href={`/api/v1/drive/original?id=${f.id}&learner=${status.learnerId}`} target="_blank" rel="noreferrer">{uiText("打开原文件")}</a>:null;
   return <article key={f.id}><h3><FileText size={17}/><span>{f.name}</span></h3>{f.preparation?f.preparation.documentKind==='questions'?<><PreparationResult value={f.preparation} onRetry={()=>void retry(f)} hideQueueNotice/>{original&&<div className="drive-result-actions">{original}</div>}</>:<MaterialImportResult value={f.preparation} onRetry={()=>void retry(f)} busy={busy} extraAction={original}/>:<><p role={f.state==='failed'?'alert':'status'}>{f.error?uiText.error(f.error):(f.parseStatus==='failed'?uiText("整理未完成，原文件已保存。"):uiText(({waiting:'已保存选择，等待导入',queued:'等待导入',saving:'正在保存原文件',saved:'文件已保存，正在整理',complete:f.sessionId?(f.sessionState==='complete'?'分章笔记已就绪':f.sessionState==='partial'?'部分笔记已就绪':f.readySections?uiText("{v0} 节笔记已就绪，继续整理中",{v0:String(f.readySections)}):'文件已保存，分章整理中'):'文件已保存，正在解析'}[f.state]??"正在处理")))}</p><div className="drive-result-actions">{f.documentVersionId&&<Link href={f.sessionId?(f.readySections?`/courses/${f.workspaceId}?tab=notes&session=${f.sessionId}`:`/courses/${f.workspaceId}?tab=materials`):`/learn/${f.workspaceId}?document=${f.documentVersionId}&view=source`}>{f.sessionId?(f.readySections?uiText("查看分章笔记"):uiText("查看课程资料")):uiText("查看原文")}</Link>}{(['failed','cancelled'].includes(f.state)||['partial','cancelled'].includes(f.sessionState??'')||f.parseStatus==='failed')&&<Button variant="outline" disabled={busy} onClick={()=>void retry(f)}>{uiText("重试")}</Button>}{original}</div></>}</article>;
  })}</div></section>}
  {provider==='quark'?<QuarkLoginDialog open={dialog} request={request} onOpenChange={closeLogin} onConnected={connectedDrive}/>:<DriveLoginDialog open={dialog} provider={provider} request={request} onOpenChange={closeLogin} onConnected={connectedDrive}/>}


 </div>;
}
