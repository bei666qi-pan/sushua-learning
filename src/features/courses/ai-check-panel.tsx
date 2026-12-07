'use client';
import {useUiText} from '@/i18n/text';

import {v7 as uuidv7} from 'uuid';
import React,{useEffect,useRef,useState} from 'react';
import {CircleAlert,ShieldCheck} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {AiActivity,AiButtonLabel} from '@/components/ui/ai-activity';
import {LoadingState} from '@/components/ui/loading-state';
import {courseRequest} from './client';
import type {CheckFinding} from './ai-check-model';
import type {CheckTarget} from './ai-check-store';
type View={id:string;state:string;error?:string;restartable?:boolean;entries:Array<{id:string;label:string}>;findings:CheckFinding[];evidenceIncomplete:boolean;applied?:unknown};
export function AICheckButton({workspaceId,target,learnerId,beforeOpen,onApplied,disabled=false,label='AI 检查',renderTrigger,returnFocusRef}:{workspaceId:string;target:CheckTarget;learnerId?:string;beforeOpen?:()=>Promise<string|undefined>;onApplied?:(value:unknown)=>void;disabled?:boolean;label?:string;renderTrigger?:(open:()=>void)=>React.ReactNode;returnFocusRef?:React.RefObject<HTMLElement|null>}){
 const uiText = useUiText();

 const [open,setOpen]=useState(false),[current,setCurrent]=useState(target),[quote,setQuote]=useState<{points:number;version:number}>(),[view,setView]=useState<View>(),[selected,setSelected]=useState<string[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),[readRevision,reload]=useState(0);
 const locked=useRef(false),key=useRef<string|undefined>(undefined);
 const storage=`sushua.ai-check:${learnerId??''}:${workspaceId}:${current.kind}:${current.id}:${current.version}`;
 function remember(value:{key:string;id?:string}){try{sessionStorage.setItem(storage,JSON.stringify(value));}catch{}}
 async function beginOpen(){if(locked.current||disabled)return;locked.current=true;setError('');try{const version=beforeOpen?await beforeOpen():target.version;if(!version)return;setCurrent({...target,version});setQuote(undefined);setView(undefined);setSelected([]);setOpen(true);}catch(e){setError((e as Error).message);}finally{locked.current=false;}}
 useEffect(()=>{
  if(!open)return;
  let alive=true;const controller=new AbortController();key.current=undefined;
  async function load(){
   setError('');
   try{
    let saved:{key?:string;id?:string}|undefined;try{saved=JSON.parse(sessionStorage.getItem(storage)??'null');}catch{}
    key.current=saved?.key;
    if(saved?.id){const value=await courseRequest<View>(workspaceId,'ai-check?id='+encodeURIComponent(saved.id),undefined,undefined,learnerId,controller.signal);if(alive)setView(value);return;}
    const value=await courseRequest<{points:number;version:number}>(workspaceId,'ai-check?action=quote&kind='+current.kind+'&id='+current.id+'&version='+current.version,undefined,undefined,learnerId,controller.signal);if(alive)setQuote(value);
   }catch(e){if(alive)setError((e as Error).message);}
  }
  void load();return()=>{alive=false;controller.abort();};
 },[open,storage,workspaceId,learnerId,current,readRevision]);
 const viewId=view?.id,viewState=view?.state;
 useEffect(()=>{
  if(!open||!viewId||!viewState||!['queued','running'].includes(viewState))return;
  let active=true;const controller=new AbortController();
  const timer=setInterval(()=>{void courseRequest<View>(workspaceId,'ai-check?id='+viewId,undefined,undefined,learnerId,controller.signal).then(value=>{if(active)setView(value);}).catch(e=>{if(active)setError((e as Error).message);});},2000);
  return()=>{active=false;controller.abort();clearInterval(timer);};
 },[open,viewId,viewState,workspaceId,learnerId]);
 async function start(){if(!quote||locked.current)return;locked.current=true;setBusy(true);setError('');try{
  key.current??=uuidv7();remember({key:key.current});
  const value=await courseRequest<{id:string}>(workspaceId,'ai-check',{action:'create',target:current,version:quote.version,points:quote.points},key.current,learnerId);remember({key:key.current,id:value.id});
  setView(await courseRequest<View>(workspaceId,'ai-check?id='+value.id,undefined,undefined,learnerId));
 }catch(e){setError((e as Error).message);}finally{locked.current=false;setBusy(false);}}
 async function apply(){if(!view||!selected.length||locked.current)return;locked.current=true;setBusy(true);setError('');try{
  if(current.kind==='note'){const event=new CustomEvent('sushua:note-before-apply',{cancelable:true,detail:{workspaceId,noteId:current.id}});window.dispatchEvent(event);if(event.defaultPrevented)throw Error('当前笔记还有未保存的修改，请先保存。');}
  const result=await courseRequest(workspaceId,'ai-check',{action:'apply',id:view.id,selected},undefined,learnerId);setView({...view,applied:result});onApplied?.(result);
 }catch(e){setError((e as Error).message);}finally{locked.current=false;setBusy(false);}}
 const active=view&&['queued','running'].includes(view.state);
 async function restart(){if(!view||locked.current)return;locked.current=true;setBusy(true);setError('');try{await courseRequest(workspaceId,'jobs',{action:'retry',id:view.id},undefined,learnerId);setView({...view,state:'queued',error:undefined});}catch(e){setError((e as Error).message);}finally{locked.current=false;setBusy(false);}}
 return <>{renderTrigger?renderTrigger(()=>void beginOpen()):<Button variant="ghost" disabled={disabled} onClick={()=>void beginOpen()}><ShieldCheck data-icon="inline-start"/>{uiText(label)}</Button>}<Dialog open={open} onOpenChange={setOpen}><DialogContent className="ai-check-dialog max-h-[85dvh] overflow-y-auto" onCloseAutoFocus={event=>{if(returnFocusRef?.current?.isConnected){event.preventDefault();returnFocusRef.current.focus();}}}><DialogHeader><DialogTitle>{uiText(label)}</DialogTitle><DialogDescription>{uiText("对照当前内容与可读原文，列出有依据的疑点。采用后才更新原内容。")}</DialogDescription></DialogHeader>
 {!view&&!quote&&!error&&<LoadingState label={uiText("正在准备检查…")}/>}
 {!view&&quote&&<div className="ai-check-quote"><Button disabled={busy} onClick={()=>void start()}><AiButtonLabel busy={busy} label={label==='AI 复核'?uiText("开始复核"):uiText("开始检查")}/></Button></div>}
 {active&&<AiActivity state={view.state==='queued'?'queued':'running'} label={view.state==='queued'?uiText("已提交，等待检查…"):uiText("正在检查，原内容已保留…")}/>}
 {view?.state==='failed'&&<div className="ai-check-state"><div className="ai-check-state-copy"><CircleAlert aria-hidden="true"/><div><strong>{uiText("检查未完成")}</strong><p role="status">{view.error??uiText("原内容已保留。")}</p></div></div>{view.restartable&&<Button variant="outline" disabled={busy} onClick={()=>void restart()}>{uiText("继续检查")}</Button>}</div>}
 {view?.state==='complete'&&<div className="ai-check-findings">{view.evidenceIncomplete&&<p>{uiText("部分原文不可用，本次仅依据可读内容。")}</p>}{view.findings.length===0?<p>{uiText("未发现有依据的疑点。")}</p>:view.findings.map(f=><label key={f.targetId} className="ai-check-finding"><input type="checkbox"  aria-label={uiText("采用")+(view.entries.find(e=>e.id===f.targetId)?.label??uiText("这项建议"))} disabled={f.replacement===null||busy||!!view.applied} checked={selected.includes(f.targetId)} onChange={event=>setSelected(items=>event.target.checked?[...items,f.targetId]:items.filter(id=>id!==f.targetId))}/><span className="ai-check-finding-copy"><strong>{view.entries.find(e=>e.id===f.targetId)?.label}</strong><p>{f.reason}</p><blockquote>{f.evidence.quote}</blockquote>{f.replacement!==null&&<p>{f.replacement}</p>}</span></label>)}{view.applied?<p role="status">{uiText("已采用，历史版本已保留。")}</p>:view.findings.some(f=>f.replacement!==null)&&<Button disabled={busy||!selected.length} onClick={()=>void apply()}>{uiText("采用所选建议")}</Button>}</div>}
 {error&&<div className="ai-check-state"><div className="ai-check-state-copy"><CircleAlert aria-hidden="true"/><div><strong>{uiText("暂时无法完成操作")}</strong><p role="alert">{uiText.error(error)}</p></div></div><Button variant="outline" disabled={busy} onClick={()=>reload(value=>value+1)}>{uiText("重试读取")}</Button></div>}
 </DialogContent></Dialog>{!open&&error&&<span role="alert">{uiText.error(error)}</span>}</>;
}
