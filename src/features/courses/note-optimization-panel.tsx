'use client';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowUp,Undo2,LayoutList,Smile,Type,ChevronDown,Workflow,X} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Textarea} from '@/components/ui/textarea';
import {Field,FieldGroup,FieldLabel} from '@/components/ui/field';
import {AiActivity} from '@/components/ui/ai-activity';
import {LoadingState} from '@/components/ui/loading-state';
import {useResumableRead} from '@/hooks/use-resumable-read';
import {courseRequest,requestCourseJob} from './client';
import {NoteDocument} from './note-document';
import {noteChangeSummary} from './note-presentation';
import {learningIssueMessage,isUncertainLearningIssue} from '@/features/ai/learning-issue';
import {notifyNoteUpdated,sameNoteRange,appliedNoteVersion,type NoteOptimizationTarget,type NoteOptimizationView} from './note-optimization-contract';
import type {NoteRange} from './note-optimization';
import type {CourseArtifact,CourseSource,NoteNode} from './model';

const suggestions=[
 {label:'生成流程图',icon:Workflow,instruction:'在合适的段落后生成一张可交互图解，用节点和箭头讲清步骤、分支或关系。保留原有正文、事实、公式和引用。没有明确先后顺序时用关系图，不虚构步骤或数值。'},
 {label:'表情与图标',icon:Smile,instruction:'增加一些有助于阅读的表情图标：用 📌 标出重点、💡 标出理解提示、⚠️ 标出原文已有的易错点。标题和重点适量使用，保持事实、公式与来源不变。'},
 {label:'清晰有层次',icon:LayoutList,instruction:'优化标题、段落和列表层级，突出关键概念，比较内容用简洁表格。保持知识点与来源完整，不新增空栏目，不把正文挤窄。'},
 {label:'字号大一点',icon:Type,instruction:'只把字号调大一点，正文内容和版心宽度保持不变。'},
];
export function NoteOptimizationPanel({workspaceId,target,onSource,onClose,inline=false,scopeLabel='当前笔记',learnerId}:{inline?:boolean;scopeLabel?:string;learnerId?:string;workspaceId:string;target:NoteOptimizationTarget;onSource:(source:CourseSource)=>void;onClose?:()=>void}){
 const uiText = useUiText();

 const [view,setView]=useState<NoteOptimizationView>(),[text,setText]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[submitting,setSubmitting]=useState('');
 const locked=useRef(false),input=useRef<HTMLTextAreaElement>(null),selection=useRef({version:target.version,range:target.range}),handled=useRef(''),announced=useRef('');
 const read=useCallback((signal:AbortSignal)=>courseRequest<NoteOptimizationView>(workspaceId,'note-optimization?noteId='+target.noteId,undefined,undefined,learnerId,signal),[workspaceId,target.noteId,learnerId]);
 const {reload:load,refresh,error:readError}=useResumableRead(read,setView);
 const active=view?.jobs.find(j=>['queued','running'].includes(j.state)),activeId=active?.id,failed=view?.jobs[0]?.state==='failed'?view.jobs[0]:undefined;
 const latestPreview=view?.previews.find(p=>['pending','discarded'].includes(String(p.body.previewState))&&p.body.targetVersion===view.note.version&&(!target.range||sameNoteRange(p.body.originalRange,target.range)));
 const candidate=latestPreview?.body.previewState==='pending'&&latestPreview.body.partial!==true?latestPreview:undefined;
 useEffect(()=>{if(!activeId)return;const timer=setInterval(()=>{void refresh();},2000);return()=>clearInterval(timer);},[activeId,refresh]);
 const conflicted=view?.previews[0]?.body.applyError==='version_conflict';
 const applied=view?.previews.find(p=>appliedNoteVersion(p)===view.note.version);
 useEffect(()=>{if(!view||!applied||announced.current===applied.id)return;announced.current=applied.id;if(applied.body.targetVersion===selection.current.version)selection.current={version:view.note.version,range:applied.body.selectionRange as NoteRange|undefined};notifyNoteUpdated(workspaceId,view.note);setNotice('已更新笔记');},[view,applied,workspaceId]);
 const resolveLatest=useRef<()=>Promise<void>>(async()=>{});
 useEffect(()=>{if(candidate&&!active&&!busy&&handled.current!==candidate.id){handled.current=candidate.id;void resolveLatest.current();}},[candidate,active,busy]);
 // Drafts survive closing the drawer without mixing accounts or notes.
 const draftKey=`sushua.note-optimization:${learnerId??'current'}:${workspaceId}:${target.noteId}:${target.range?`${target.range.from}-${target.range.to}`:'all'}`;
 useEffect(()=>{if(!draftKey)return;try{setText(sessionStorage.getItem(draftKey)??'');}catch{}},[draftKey]);
 function draft(value:string){setText(value);if(draftKey)try{if(value)sessionStorage.setItem(draftKey,value);else sessionStorage.removeItem(draftKey);}catch{}}
 async function send(instruction=text){
  if(!view||!instruction.trim()||locked.current||active)return;locked.current=true;setBusy(true);setSubmitting(instruction.trim());setError('');setNotice('');
  try{
   const range=selection.current.range;
   if(range&&view.note.version!==selection.current.version)throw Error('所选内容已更新，请回到笔记重新选择。');
   await requestCourseJob(workspaceId,'note',{mode:'reorganize',noteId:target.noteId,version:view.note.version,instruction:suggestions.find(s=>s.label===instruction.trim())?.instruction??instruction.trim(),...(range?{range}:{})});
   draft('');await load();
  }catch(e){setError((e as Error).message);}finally{locked.current=false;setBusy(false);setSubmitting('');}
 }
 function beforeApply(){
  const event=new CustomEvent('sushua:note-before-apply',{cancelable:true,detail:{workspaceId,noteId:target.noteId}});window.dispatchEvent(event);
  if(event.defaultPrevented)throw Error('当前笔记还有未保存的编辑，请先完成保存。');
 }
 async function apply(){
  if(!candidate||!view||locked.current||active)return;locked.current=true;setBusy(true);setError('');
  try{beforeApply();const note=await courseRequest<CourseArtifact>(workspaceId,'note-candidate',{id:candidate.id,action:'apply'});notifyNoteUpdated(workspaceId,note);setNotice('已更新笔记');selection.current={version:note.version,range:candidate.body.selectionRange as NoteRange|undefined};await load();}
  catch(e){setError((e as Error).message);}finally{locked.current=false;setBusy(false);}
 }
 resolveLatest.current=apply;
 async function undo(){
  if(!applied||!view||locked.current||active)return;locked.current=true;setBusy(true);setError('');
  try{beforeApply();const note=await courseRequest<CourseArtifact>(workspaceId,'note-candidate',{id:applied.id,action:'undo',version:view.note.version});selection.current={version:note.version,range:applied.body.originalRange as NoteRange|undefined};notifyNoteUpdated(workspaceId,note);setNotice('已撤销优化');await load();}
  catch(e){setError((e as Error).message);}finally{locked.current=false;setBusy(false);}
 }
 async function retry(){if(!failed||locked.current)return;locked.current=true;setBusy(true);try{await courseRequest(workspaceId,'jobs',{id:failed.id,action:'retry'});await load();}catch(e){setError((e as Error).message);}finally{locked.current=false;setBusy(false);}}
 const pending=active?.state??(submitting?'submitting':undefined);
 const preview=view?.note;
 return <section className={`note-optimization${inline?' note-optimization-inline':''}`} aria-label={uiText("AI 优化笔记")}>
  {inline?<header className="note-optimization-inline-heading"><strong>{uiText("AI 优化")}</strong><small>{target.range||candidate?.body.selectionRange?uiText("所选内容"):scopeLabel}</small><Button variant="ghost" size="icon" aria-label={uiText("收起 AI 优化")} onClick={onClose}><X size={16}/></Button></header>:<header><div className="note-optimization-title">{onClose&&<Button className="note-optimization-back" variant="ghost" size="icon" aria-label={uiText("返回笔记")} onClick={onClose}><ArrowLeft/></Button>}<strong>{uiText("AI 优化")}</strong><small>{candidate?.body.selectionRange||target.range?uiText("所选内容"):uiText("当前整篇")}</small></div>{view&&<span title={view.note.title}>{view.note.title}</span>}</header>}

  {!view?(!(error||readError)&&<LoadingState label={uiText("正在读取笔记…")} skeleton/>):<>
   <div className="note-optimization-body">
    {pending&&<AiActivity className="note-optimization-pending" state={readError?'reconnecting':pending==='queued'?'queued':'running'} label={readError?uiText("正在重新连接"):pending==='submitting'?uiText("正在提交修改…"):pending==='queued'?uiText("已提交，等待处理"):uiText("正在优化笔记…")}/>}
    {preview&&<NoteDocument content={preview.body.content as NoteNode} presentation={preview.body.presentation} sources={(preview.body.sources??[]) as CourseSource[]} onSource={onSource} showOutline={false} label={uiText("笔记正文")}/>}
    {!inline&&(view.jobs.length>0||submitting)&&<details className="note-optimization-history"><summary>{uiText("调整记录")}<span>{view.jobs.length+(submitting&&!active?1:0)}</span><ChevronDown size={14}/></summary><div className="note-optimization-conversation" role="log" aria-label={uiText("笔记优化记录")}>{[...view.jobs].reverse().map(job=>{const result=view.previews.find(p=>p.id===job.id);return <div className="note-optimization-turn" key={job.id}><p className="note-optimization-request">{job.instruction}</p>{typeof result?.body.summary==='string'&&<p>{noteChangeSummary(result.body.summary)}{result.body.previewState==='applied'?uiText(" · 已更新"):result.body.previewState==='undone'?uiText(" · 已撤销"):result.body.previewState==='discarded'?uiText(" · 已放弃"):''}</p>}</div>;})}{submitting&&!active&&<div className="note-optimization-turn"><p className="note-optimization-request">{submitting}</p></div>}</div></details>}
    {failed&&!active&&!isUncertainLearningIssue(failed.error??'')&&<div className="note-optimization-recovery">{learningIssueMessage(failed.error??'')&&<p role="status">{uiText.error(learningIssueMessage(failed.error??''))}</p>}<Button variant="ghost" disabled={busy} onClick={()=>void retry()}>{uiText("继续优化")}</Button></div>}
   </div>
  </>}
  {conflicted&&<p className="nb-error" role="status">{uiText("生成期间笔记已更新，本次优化未覆盖新内容。")}</p>}
  {(notice||applied)&&<div className="note-optimization-saved"><span role="status">{notice||uiText("已更新笔记")}</span>{applied&&<Button variant="ghost" size="sm" aria-label={uiText("撤销上次优化")} disabled={busy||!!active} onClick={()=>void undo()}><Undo2 size={15}/>{uiText("撤销")}</Button>}</div>}{(error||readError)&&<div className="note-optimization-recovery">{learningIssueMessage(error||readError)&&<p className="nb-error" role={pending&&readError&&!error?undefined:'alert'}>{uiText.error(learningIssueMessage(error||readError))}</p>}{!view&&<Button variant="ghost" onClick={()=>void load()}>{uiText("重新加载")}</Button>}</div>}
  <footer>{!pending&&<div className="note-optimization-suggestions" role="group" aria-label={uiText("优化示例")}>{suggestions.map(({label,icon:Icon})=><Button key={label} variant="outline" size="sm" disabled={!view||busy||!!active} onClick={()=>{draft(label);input.current?.focus();}}><Icon data-icon="inline-start"/>{label}</Button>)}</div>}<form onSubmit={event=>{event.preventDefault();void send();}}><FieldGroup><Field><FieldLabel className="sr-only" htmlFor="note-optimization-input">{uiText("笔记修改要求")}</FieldLabel><Textarea ref={input} id="note-optimization-input" placeholder={pending?uiText("可以先写下一步要求…"):applied?uiText("还想怎么调整？"):uiText("想怎么优化这份笔记？")} value={text} onChange={e=>draft(e.target.value)} maxLength={4000} rows={inline?1:2} disabled={!view} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void send();}}}/></Field></FieldGroup><Button type="submit" className="note-optimization-send" disabled={!view||busy||!!active||!text.trim()} aria-label={uiText("发送优化要求")}><ArrowUp/><span>{applied?uiText("继续优化"):uiText("开始优化")}</span></Button></form>{candidate&&error&&<Button variant="ghost" disabled={busy||!!active} onClick={()=>void apply()}>{uiText("重试更新笔记")}</Button>}</footer>
 </section>;
}
