'use client';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useState} from 'react';
import {useResumableRead} from '@/hooks/use-resumable-read';
import {useSourceOrganization} from './use-source-organization';
import {SourceReadingView} from './source-reading-view';
import {ClassroomRecoveryButton} from './classroom-recovery-button';
import {FileText} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {AiActivity} from '@/components/ui/ai-activity';
import {LoadingState} from '@/components/ui/loading-state';
import {courseRequest} from './client';
import {NoteDocument} from './note-document';
import {ManagedClassroomTranscript} from './transcript-topic-controls';
import {timeLabel,type SessionView,type TranscriptSlice} from './progressive-model';
import type {TranscriptOrganizationView} from './transcript-organization-contract';
import {cleanAsrText,classroomTranscriptText} from '@/features/audio/asr-text';

const isRunning=(value:TranscriptOrganizationView)=>value.running||value.source?.state==='finishing';
const needsReconcile=(value:TranscriptOrganizationView)=>value.edits.some(edit=>edit.state==='pending');

export function TranscriptOrganizationPanel({workspaceId,learnerId,sessionId,lines,sectionId,sectionPicker}:{workspaceId:string;learnerId:string;sessionId:string;lines:TranscriptSlice[];sectionId?:string;sectionPicker?:React.ReactNode}){
 const uiText = useUiText();

 const [open,setOpen]=useState(false),[selected,setSelected]=useState<string[]>([]);
 const organization=useSourceOrganization<TranscriptOrganizationView>({courseId:workspaceId,learnerId,resource:`sessions/${sessionId}/transcript-organization`,isRunning,needsReconcile});
 const {value:view,original,onOriginalChange,busy}=organization,error=organization.actionError||organization.error;
 const available=view?.sections.filter(s=>s.available).map(s=>s.id)??[];
 async function create(){
  const storage=`sushua.transcript-edit:${learnerId}:${workspaceId}:${sessionId}:${[...selected].sort().join(',')}`;
  if(await organization.create(storage,{sectionIds:selected}))setSelected([]);
 }
 const unfinishedClassroom=view?.source?.kind==='classroom'&&view.source.state==='active';
 const preparing=view?.source?.state==='finishing';
 const hasTranscript=!!view?.source?.transcriptCount||lines.some(line=>line.text.trim());
 const currentSection=view?.sections.find(section=>section.id===sectionId);
 const [sectionLines,setSectionLines]=useState<{identity:string;lines:TranscriptSlice[]}>();
 const identity=`${workspaceId}:${learnerId}:${sessionId}:${sectionId}`,sequencesKey=JSON.stringify(currentSection?.sequences??[]);
 const readSection=useCallback(async(signal:AbortSignal)=>{
  const sequences=JSON.parse(sequencesKey) as number[],found=new Map<number,TranscriptSlice>();let cursor=sequences[0];const wanted=new Set(sequences);
  while(cursor!==undefined){const result=await courseRequest<SessionView>(workspaceId,`sessions/${sessionId}?transcriptCursor=${cursor}`,undefined,undefined,learnerId,signal);for(const line of result.transcript)if(wanted.has(line.sequence))found.set(line.sequence,line);if(sequences.every(sequence=>found.has(sequence)))break;const next=result.transcriptNextCursor;if(next===undefined||next<=cursor||next>sequences[sequences.length-1])break;cursor=next;}
  if(!sequences.every(sequence=>found.has(sequence)))throw Error('这节原文暂时无法完整读取。');return sequences.map(sequence=>found.get(sequence)!);
 },[workspaceId,sessionId,learnerId,sequencesKey]);
 const source=useResumableRead(sectionId&&currentSection?readSection:undefined,lines=>setSectionLines({identity,lines}));
 const retry=async()=>{await Promise.all([source.reload(),organization.reload()]);};
 const applied=view?.sections.filter(s=>s.applied)??[];
 const currentApplied=sectionId?applied.filter(section=>section.id===sectionId):applied;
 const edits=view?.edits??[];
 const liveApplied=(view?.ranges??[]).filter(edit=>edit.current&&edit.state==='applied'&&edit.content&&(!currentSection||edit.endMs>currentSection.startMs&&edit.startMs<currentSection.endMs));
 const hasOrganized=currentApplied.length>0||liveApplied.length>0;
 const renderedRanges=new Set<string>();
 const bySequence=new Map(applied.flatMap(section=>section.sequences.map(sequence=>[sequence,section] as const)));
 const projectText=view?.source?.kind==='classroom'?classroomTranscriptText:cleanAsrText;
 const displayedLines=(sectionId?(sectionLines?.identity===identity?sectionLines.lines:[]):lines)
  .map(line=>({...line,text:projectText(line.text)}))
  .filter(line=>line.text||line.state==='failed'||!original&&bySequence.has(line.sequence));
 return <div className="transcript-organization">
  {sectionPicker&&<div className="course-section-heading transcript-section-heading">{sectionPicker}{currentSection&&<p className="course-section-meta">{timeLabel(currentSection.startMs)}–{timeLabel(currentSection.endMs)}</p>}</div>}
  <SourceReadingView organization={{hasOrganized,original,onOriginalChange,disabled:!view,activity:busy?'submitting':view?.running?'running':undefined,onOrganize:()=>{setOpen(true);setSelected(sectionId&&available.includes(sectionId)?[sectionId]:available.length===1?available:[]);void organization.reload();}}} label={original||!hasOrganized?uiText("原始转写"):uiText("整理版转写")} loading={!!sectionId&&(!view||!!currentSection&&sectionLines?.identity!==identity)&&!(currentApplied.length&&!original)&&!source.error&&!organization.error} empty={!!view&&!hasOrganized&&!displayedLines.length&&!source.loading} error={source.error||(!open?error:'')} onRetry={retry}>
   {view?.source?.kind==='classroom'&&(original||!currentApplied.length)?<ManagedClassroomTranscript workspaceId={workspaceId} sessionId={sessionId} learnerId={learnerId} lines={displayedLines} enabled={false} showStatus={false} organization={original?undefined:{ranges:view.ranges??[],busy,onOrganize:range=>{void organization.create(`sushua.live-transcript-edit:${learnerId}:${workspaceId}:${sessionId}:${range.startMs}:${range.endMs}`,{range});}}}/>:sectionId&&!original&&currentApplied[0]?.applied?.content?<NoteDocument content={currentApplied[0].applied.content} label={uiText("{v0}整理原文", {v0: String(currentApplied[0].title)})} sourceControl={false} showOutline={false}/>:displayedLines.map((line,index)=>{const section=!original?bySequence.get(line.sequence):undefined;
    const range=!original&&!section?liveApplied.find(edit=>line.startMs>=edit.startMs&&line.startMs<edit.endMs):undefined;
    if(range){if(renderedRanges.has(range.id))return null;renderedRanges.add(range.id);return <section key={range.id} className="transcript-organized-section"><header><time>{timeLabel(range.startMs)}–{timeLabel(range.endMs)}</time></header><NoteDocument content={range.content!} label={uiText("整理版转写")} sourceControl={false} showOutline={false}/></section>;}
    if(!section){const previous=index>0&&!original?bySequence.get(displayedLines[index-1].sequence):undefined;return <div className="transcript-original-line" key={line.sequence}><div className="transcript-line-meta"><time>{timeLabel(line.startMs)}</time>{!original&&currentApplied.length>0&&(index===0||previous)&&<span>{uiText("原始转写")}</span>}</div><p>{line.text||uiText("这一段没有识别到文字。")}</p></div>;}if(section.sequences.find(sequence=>displayedLines.some(item=>item.sequence===sequence))!==line.sequence)return null;return <section key={section.id} className="transcript-organized-section"><header>{!sectionId&&<time>{timeLabel(section.startMs)}–{timeLabel(section.endMs)}</time>}</header><NoteDocument content={section.applied!.content!} label={uiText("{v0}整理原文", {v0: String(section.title)})} sourceControl={false} showOutline={false}/></section>;})}
  </SourceReadingView>
  <Dialog open={open} onOpenChange={setOpen}><DialogContent className="transcript-organization-dialog"><DialogHeader><DialogTitle>{uiText("AI 整理原文")}</DialogTitle><DialogDescription>{uiText("整理转写文字，保留原始内容。")}</DialogDescription></DialogHeader>
   {error&&<p role="alert" className="nb-error">{uiText.error(error)}</p>}
   {!view?<LoadingState label={uiText("正在读取小节…")}/>:<>
    {view.sections.length>0?<>
    <div className="transcript-organization-select-actions"><strong>{uiText("选择小节")}</strong><span>{uiText("已选")}{selected.length} {uiText("节")}</span><Button size="sm" variant="ghost" disabled={busy||!available.length} onClick={()=>setSelected(selected.length===available.length?[]:available)}>{selected.length===available.length&&available.length?uiText("取消全选"):uiText("全选")}</Button></div>
    <div className="transcript-organization-options">{view.sections.map(section=><label key={section.id}><input type="checkbox" checked={selected.includes(section.id)} disabled={busy||!section.available} onChange={event=>setSelected(current=>event.target.checked?[...current,section.id]:current.filter(id=>id!==section.id))}/><span><strong>{section.title}</strong><small>{timeLabel(section.startMs)}–{timeLabel(section.endMs)}{!section.available?uiText(" · 原文尚未就绪"):section.applied?uiText(" · 已整理"):''}</small></span></label>)}</div>
    <Button className="transcript-organization-submit" disabled={busy||!selected.length||selected.some(id=>edits.some(e=>e.sectionId===id&&['queued','generating'].includes(e.state)))} onClick={()=>void create()}>{busy?uiText("正在提交…"):selected.length?uiText("整理 {v0} 节", {v0: String(selected.length)}):uiText("整理")}</Button></>:<div className="transcript-organization-empty"><FileText size={24} aria-hidden="true"/><h3>{view.source?.canRecover?uiText("已有转写可整理"):unfinishedClassroom?uiText("课堂尚未结束"):preparing?uiText("正在准备小节"):hasTranscript?uiText("转写尚未形成小节"):uiText("暂无可整理的转写")}</h3><p>{view.source?.canRecover?uiText("先整理已保存的内容，原设备上的录音仍可继续同步。"):unfinishedClassroom?uiText("返回课堂结束录音后，即可整理已转写的内容。"):preparing?uiText("小节准备好后，即可选择整理。"):hasTranscript?uiText("已有转写已保留，请返回课堂查看处理状态。"):uiText("请先完成录音转写，再整理原文。")}</p>{view.source?.canRecover?<ClassroomRecoveryButton sessionId={sessionId} learnerId={learnerId} onRecovered={organization.reload}/>:unfinishedClassroom?<Button asChild><a href={`/classroom?recover=${sessionId}`}>{uiText("返回课堂")}</a></Button>:<Button variant="outline" disabled={organization.loading} onClick={()=>void organization.reload()}>{organization.loading?uiText("正在刷新…"):uiText("刷新状态")}</Button>}</div>}
    {edits.length>0&&<div className="transcript-organization-results"><h3>{uiText("整理进度")}</h3>{edits.map(edit=>{const section=view.sections.find(s=>s.id===edit.sectionId);return <section key={edit.id}><header><strong>{section?.title??uiText("小节")}</strong><AiActivity variant="compact" state={edit.state==='failed'?'failed':edit.state==='applied'?'complete':edit.state==='queued'?'queued':'running'} label={edit.state==='failed'?uiText("未完成"):edit.state==='applied'?uiText("已整理"):edit.state==='queued'?uiText("正在准备"):uiText("正在整理")}/></header>{edit.state==='failed'&&<p>{edit.error}</p>}</section>;})}</div>}
   </>}
  </DialogContent></Dialog>
 </div>;
}
