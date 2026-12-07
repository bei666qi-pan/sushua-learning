'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {ActionMenu,ActionMenuItem} from '@/components/ui/action-menu';
import {MessageCircle,MoreHorizontal} from 'lucide-react';
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {GeneratedLearningResult} from '@/features/generation/generated-learning-result';
import {ensureSiteAiConsent} from '@/features/ai/site-consent-browser';
import {courseRequest} from './client';
import {openLearningAssistant} from './assistant-events';
import type {CourseArtifact} from './model';
import {verifiedSelectionRange,type SelectionRange} from './selection-range';
type Result={jobId:string;state:string;kind:'questions'|'flashcards';versionIds:string[];learnerId:string;error?:string};
function preparationMessage(result:Result){
 if(['queued','running','cancel_requested'].includes(result.state))return '正在准备，可以先继续阅读笔记。';
 if(result.state==='cancelled')return '已取消准备，原笔记已保留。';
 if(result.error==='insufficient_grounding')return '资料依据不足，暂未形成可用内容。原笔记已保留。';
 return '准备未完成，原笔记已保留。';
}
export function NoteSelectionActions({workspaceId,learnerId,selection,save,getSelectionRange,onOptimize,onVisualize}:{onVisualize?:()=>void;onOptimize?:()=>void;workspaceId:string;learnerId:string;selection:string;save:()=>Promise<CourseArtifact|undefined>;getSelectionRange?:()=>SelectionRange|undefined}){
 const uiText = useUiText();

 const explanation=useRef<{identity:string;id:string}|undefined>(undefined);
 const [result,setResult]=useState<Result>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{if(!result?.jobId||!['queued','running','cancel_requested'].includes(result.state))return;let alive=true,running=false;const refresh=async()=>{if(running||document.hidden)return;running=true;try{const next=await courseRequest<Result>(workspaceId,'note-learning?job='+result.jobId);if(alive)setResult(next);}catch{if(alive)setError('暂时无法读取准备进度，请稍后重试。');}finally{running=false;}};const timer=setInterval(()=>void refresh(),1500);void refresh();return()=>{alive=false;clearInterval(timer);};},[workspaceId,result?.jobId,result?.state]);
 async function act(kind:'explain'|'practice'|'cards'){
  if(busy||!selection.trim())return;const frozenRange=getSelectionRange?.(),returnFocus=document.activeElement instanceof HTMLElement?document.activeElement:undefined;setBusy(true);setError('');try{
   const note=await save();if(!note)throw Error('请先保存笔记，再继续。');
   if(kind==='explain'){const range=verifiedSelectionRange(note.body.content,selection,frozenRange),identity=JSON.stringify([learnerId,workspaceId,note.id,note.version,selection,range]);const request=explanation.current?.identity===identity?explanation.current:{identity,id:crypto.randomUUID()};explanation.current=request;openLearningAssistant({scope:{workspaceId,context:{kind:'selection',noteId:note.id,version:note.version,quote:selection,...(range?{range}:{})},label:'所选笔记'},question:'请解释这段内容，帮助我理解。',startRequest:{id:request.id,learnerId,question:'请解释这段内容，帮助我理解。'},returnFocus});return;}
   const current=await ensureSiteAiConsent();if(current!==learnerId)throw Error('学习身份已变化，请刷新页面。');
   setResult(await courseRequest<Result>(workspaceId,'note-learning',{noteId:note.id,version:note.version,quote:selection,kind},undefined,learnerId));
  }catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 return <>{selection.trim()&&<div className="note-selection-actions" role="toolbar" aria-label={uiText("选段学习操作")}>
  <Button variant="ghost" disabled={busy} onClick={()=>void act('explain')}><MessageCircle data-icon="inline-start"/>{uiText("解释")}</Button>
  <ActionMenu trigger={<Button variant="ghost" size="icon" disabled={busy} aria-label={uiText("更多选段操作")}><MoreHorizontal/></Button>}>
   {onOptimize&&<ActionMenuItem onSelect={onOptimize}>{uiText("优化选段")}</ActionMenuItem>}
   {onVisualize&&<ActionMenuItem onSelect={onVisualize}>{uiText("生成配图")}</ActionMenuItem>}
   <ActionMenuItem onSelect={()=>void act('practice')}>{uiText("生成练习")}</ActionMenuItem>
   <ActionMenuItem onSelect={()=>void act('cards')}>{uiText("生成闪卡")}</ActionMenuItem>
  </ActionMenu>
 </div>}{error&&<p role="alert">{uiText.error(error)}</p>}
 <Dialog open={!!result} onOpenChange={v=>{if(!v)setResult(undefined);}}><DialogContent className="note-learning-dialog"><DialogTitle>{result?.kind==='questions'?uiText("所选内容练习"):uiText("把重点加入复习")}</DialogTitle><DialogDescription className="sr-only">{uiText("根据所选笔记关联的原文准备。")}</DialogDescription>{result&&(!result.versionIds.length?<p role="status">{preparationMessage(result)}</p>:<GeneratedLearningResult kind={result.kind} workspaceId={workspaceId} learnerId={learnerId} jobId={result.jobId} versionIds={result.versionIds}/> )}</DialogContent></Dialog></>;
}
