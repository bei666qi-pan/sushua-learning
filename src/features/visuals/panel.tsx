'use client';
import {useUiText} from '@/i18n/text';

import {AiActivity,AiButtonLabel} from '@/components/ui/ai-activity';
import React,{useEffect,useRef,useState} from 'react';
import Image from 'next/image';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {Textarea} from '@/components/ui/textarea';
import {Download,Maximize2,ImagePlus,X} from 'lucide-react';
import {ensureSiteAiConsent} from '@/features/ai/site-consent-browser';
import {notifyEnergyChanged,useEnergy,EnergyRecoveryLink} from '@/features/energy/client';
import type {CourseArtifact} from '@/features/courses/model';
import {notifyNoteUpdated} from '@/features/courses/note-optimization-contract';
import {ensureVisualImage,visualRequest} from './browser';
import {visualCaptionParagraphs} from './caption';
import {visualMedia,type VisualResult,type VisualTarget} from './model';

export function VisualPanel({target,learnerId,onClose,embedded=false}:{embedded?:boolean;target:VisualTarget;learnerId?:string;onClose:()=>void}){
 const uiText = useUiText();

 const {snapshot}=useEnergy();
 const [result,setResult]=useState<VisualResult>(),[instruction,setInstruction]=useState(''),[error,setError]=useState(''),[connection,setConnection]=useState(false),[code,setCode]=useState(''),[busy,setBusy]=useState(false),[src,setSrc]=useState(''),[zoom,setZoom]=useState(false),[loading,setLoading]=useState(true);
 const deliver=useRef(false),handled=useRef('');
 const locked=useRef(false),key=useRef<string|undefined>(undefined),submitted=useRef('');
 const currentResult=useRef(result);currentResult.current=result;
 const currentTarget=useRef(target);
 const active=!!result&&['queued','running'].includes(result.state);
 const visualId=result?.id,currentLearner=result?.learnerId;
 const price=snapshot?.prices.image,cost=price?Math.ceil(1/price.units)*price.points:3;
 useEffect(()=>{
  const controller=new AbortController();let alive=true;
  void visualRequest<VisualResult|null>('/search',{target},learnerId,undefined,controller.signal).then(value=>{
   if(!alive||!value)return;
   deliver.current=!!value.noteId&&(!value.inserted||['queued','running'].includes(value.state));setResult(value);if(value.state==='complete')setInstruction('');
  }).catch(cause=>{if(alive&&!controller.signal.aborted)setError(cause.message);}).finally(()=>{if(alive)setLoading(false);});
  return()=>{alive=false;controller.abort();};
 },[target,learnerId]);
 useEffect(()=>{
  if(!active||!visualId)return;let alive=true,running=false;const controller=new AbortController();
  const read=async()=>{if(running||document.hidden)return;running=true;try{const next=await visualRequest<VisualResult>('/'+visualId,undefined,currentLearner,undefined,controller.signal);if(alive){setResult(next);setError('');setConnection(false);if(!['queued','running'].includes(next.state))notifyEnergyChanged();}}catch{if(alive&&!controller.signal.aborted)setConnection(true);}finally{running=false;}};
  const timer=setInterval(()=>void read(),2500);void read();return()=>{alive=false;controller.abort();clearInterval(timer);};
 },[active,visualId,currentLearner]);
 useEffect(()=>{
  const selected=currentResult.current;if(embedded||selected?.state!=='complete')return;let alive=true;
  void ensureVisualImage(selected).then(url=>{if(alive)setSrc(url);}).catch(cause=>{if(alive)setError((cause as Error).message||'配图暂时无法显示，请重新打开。');});
  return()=>{alive=false;};
 },[result?.id,result?.state,embedded]);
 async function generate(){
  if(locked.current||active)return;locked.current=true;setBusy(true);setError('');setCode('');
  const text=instruction.trim()||target.question||'为当前笔记生成一张重点总览，帮助理解。';
  try{
   const actor=await ensureSiteAiConsent();if(learnerId&&actor!==learnerId)throw Error('学习身份已变化，请刷新页面。');
   const request={target:currentTarget.current,instruction:text,...(result?.state==='complete'&&instruction.trim()&&(!result.noteId||currentTarget.current.version===(result.insertedVersion??result.version))?{parentId:result.id}:{})},fingerprint=JSON.stringify(request);
   // An interrupted submission uses the same key until its receipt is known.
   const storageKey='sushua.visual-submit:'+actor+':'+(target.noteId??target.workspaceId??'general');
   if(submitted.current!==fingerprint){key.current=undefined;submitted.current=fingerprint;}
   if(!key.current){const old=JSON.parse(sessionStorage.getItem(storageKey)??'null');key.current=old?.fingerprint===fingerprint?old.key:crypto.randomUUID();sessionStorage.setItem(storageKey,JSON.stringify({fingerprint,key:key.current}));}
   const next=await visualRequest<VisualResult>('',request,actor,key.current);deliver.current=!!next.noteId;setResult(next);setInstruction('');sessionStorage.removeItem(storageKey);key.current=undefined;notifyEnergyChanged();
  }catch(cause){setError((cause as Error).message);setCode((cause as {code?:string}).code??'');}finally{setBusy(false);locked.current=false;}
 }
 async function insert(){
  if(!result||locked.current)return;
  const detail={workspaceId:result.workspaceId,noteId:result.noteId};
  if(!window.dispatchEvent(new CustomEvent('sushua:note-before-apply',{detail,cancelable:true}))){setError('当前笔记有未保存的修改，请先保存后再插入。');return;}
  locked.current=true;setBusy(true);setError('');
  try{const note=await visualRequest<CourseArtifact>('/'+result.id+'/insert',{},result.learnerId);currentTarget.current={...target,version:note.version};notifyNoteUpdated(result.workspaceId,note);setResult({...result,inserted:true,insertedVersion:note.version});if(embedded)onClose();}
  catch(cause){setError((cause as Error).message);setCode((cause as {code?:string}).code??'');}finally{setBusy(false);locked.current=false;}
 }
 const insertLatest=useRef(insert);insertLatest.current=insert;
 useEffect(()=>{if(result?.state==='complete'&&result.noteId&&deliver.current&&handled.current!==result.id){handled.current=result.id;void insertLatest.current();}},[result]);
 async function resume(){
  if(!result||locked.current)return;locked.current=true;setBusy(true);setError('');
  try{setResult(await visualRequest<VisualResult>('/'+result.id+'/resume',{},result.learnerId));}
  catch(cause){setError((cause as Error).message);}finally{locked.current=false;setBusy(false);}
 }
 const content=<>
  {loading?<p role="status">{uiText("正在读取图解…")}</p>:<>
   {active&&<AiActivity variant={src?'inline':'content'} state={connection?'reconnecting':result.state==='queued'?'queued':'running'} label={connection?uiText("正在重新连接"):result.state==='queued'?uiText("正在准备"):uiText("正在生成图解")} detail={target.noteId?'完成后自动加入笔记':'可以继续阅读，稍后回来查看'} skeleton={!src}/>}
   {result?.state==='failed'&&<div role="alert"><p>{result.error??uiText("这次配图未能完成。")}</p>{result.canResume&&<Button variant="outline" disabled={busy} onClick={()=>void resume()}>{uiText("重试")}</Button>}</div>}
   {!embedded&&src&&<figure className="learning-visual-preview"><button type="button" className="learning-visual-zoom" onClick={()=>setZoom(true)} aria-label={uiText("放大图解")}><Image src={src} alt={result?.plan?.title??uiText("学习配图")} width={1152} height={864} unoptimized/><Maximize2 aria-hidden="true"/></button><figcaption className="visual-caption">{visualCaptionParagraphs(result?.plan?.caption??'').map((text,index)=><p key={index}>{text}</p>)}</figcaption></figure>}
   {!embedded&&result?.state==='complete'&&!src&&!error&&<p role="status">{uiText("正在准备图解预览…")}</p>}
   {embedded&&result?.state==='complete'&&!result.inserted&&error&&<Button variant="outline" disabled={busy} onClick={()=>void insert()}>{uiText("重试加入笔记")}</Button>}
   {error&&<p role="alert" className="learning-visual-error">{uiText.error(error)}</p>}
   <EnergyRecoveryLink code={code} compact/>
   {!embedded&&src&&<div className="learning-visual-actions">{result?.noteId&&<Button disabled={busy||result.inserted} onClick={()=>void insert()}><ImagePlus data-icon="inline-start"/>{result.inserted?uiText("已插入笔记"):uiText("插入笔记")}</Button>}<Button variant="outline" asChild><a href={visualMedia(result!.id)+'?download=1'}><Download data-icon="inline-start"/>{uiText("下载")}</a></Button></div>}
   {!active&&<form className="learning-visual-compose" onSubmit={event=>{event.preventDefault();void generate();}}><label htmlFor="visual-instruction" className="sr-only">{uiText("图解要求")}</label><Textarea id="visual-instruction" value={instruction} onChange={event=>setInstruction(event.target.value)} maxLength={4000} rows={2} disabled={busy} placeholder={result?.inserted?uiText("再画一张，想重点理解什么？"):uiText("想重点理解什么？（可选）")}/><div><span>{cost} {uiText("体力 / 张")}</span><Button type="submit" disabled={busy}><AiButtonLabel busy={busy} label={result?uiText("重新生成"):uiText("生成配图")}/></Button></div></form>}
  </>}
 </>;
 if(embedded)return <section className="note-visual-compose-inline" aria-label={uiText("笔记配图")}><header><strong>{uiText("生成配图")}</strong><Button variant="ghost" size="icon" aria-label={uiText("收起配图")} onClick={onClose}><X size={16}/></Button></header>{content}</section>;
 return <><Dialog open onOpenChange={open=>{if(!open)onClose();}}><DialogContent className="learning-visual-dialog"><DialogTitle>{result?.plan?.title??uiText("生成配图")}</DialogTitle><DialogDescription className="sr-only">{uiText("生成学习配图；笔记配图完成后会直接加入正文。")}</DialogDescription>{content}
 </DialogContent></Dialog><Dialog open={zoom} onOpenChange={setZoom}><DialogContent className="learning-visual-full"><DialogTitle className="sr-only">{result?.plan?.title??uiText("图解")}</DialogTitle><DialogDescription className="sr-only">{uiText("放大查看图解")}</DialogDescription>{src&&<Image src={src} alt={result?.plan?.title??uiText("学习配图")} width={1152} height={864} unoptimized/>}</DialogContent></Dialog></>;
}
