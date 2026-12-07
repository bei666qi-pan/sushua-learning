'use client';
import {useUiText} from '@/i18n/text';

import React,{useState} from 'react';
import {Star,HelpCircle,MessageSquare,Pencil,BookOpen} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Badge} from '@/components/ui/badge';
import {Tabs,TabsList,TabsTrigger} from '@/components/ui/tabs';
import {cn} from '@/lib/utils';
import {NotebookCards,NotebookRecovery,addNotebookCard,type NotebookController} from './notebook-cards';
import {classroomTranscriptText} from '@/features/audio/asr-text';
import type {ClassMarker, LiveNote} from './live-notes';

function label(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, '0')}`;
}

export function LiveTranscriptPanel({lines, markers, onToggle, status,notebook,workspaceId='',learnerId='',onQuestion,currentSeconds=0}: {
  lines: LiveNote[];
  markers: ClassMarker[];
  onToggle: (sequence: number) => void;
  status?: string;
  notebook?:NotebookController;
  workspaceId?:string;
  learnerId?:string;
  onQuestion?:(sequence:number)=>void;
  currentSeconds?:number;
}) {
 const uiText = useUiText();

  const [filter,setFilter]=useState('all');
  const visible = lines.map(line=>({...line,text:classroomTranscriptText(line.text)})).filter(line => line.status !== 'done' || line.text);
  if(notebook)return <section className="nb-live" aria-label={uiText("课堂笔记")}>
   <header className="nb-live-head"><div><span className="nb-eyebrow">CLASS NOTEBOOK</span><h2><BookOpen size={19}/>{uiText("这一节，记下来")}</h2><p>{uiText("听课时标记重点，留下自己的理解")}</p></div><Badge variant="secondary">{uiText("实时转写")}</Badge></header>
   <div className="nb-live-toolbar"><Tabs value={filter} onValueChange={setFilter}><TabsList aria-label={uiText("笔记筛选")}><TabsTrigger value="all">{uiText("全部")}</TabsTrigger><TabsTrigger value="important">{uiText("重点")}</TabsTrigger><TabsTrigger value="question">{uiText("疑问")}</TabsTrigger></TabsList></Tabs><span className="nb-save-status" role="status">{notebook.status}</span></div>
   {status&&<p role="status" className="nb-save-status">{status}</p>}
   {notebook.error&&<p className="nb-error" role="alert">{notebook.error}</p>}
   <NotebookRecovery notebook={notebook} workspaceId={workspaceId} learnerId={learnerId}/>
   <div className="nb-transcript">{visible.filter(line=>filter==='all'||markers.some(m=>m.sequence===line.sequence&&m.type===filter)).map(line=>{
    const important=markers.some(m=>m.type==='important'&&m.sequence===line.sequence),question=markers.some(m=>m.type==='question'&&m.sequence===line.sequence);
    const text=line.status==='pending'?'正在转写…':line.status==='failed'?'这一段暂未转写出来，录音仍会保留。':line.text;
    const cards=notebook.value.cards.filter(c=>c.sequence===line.sequence);
    return <article key={line.sequence} className={cn('nb-transcript-row',cards.length>0&&'has-cards')}>
     <div className={cn('nb-spoken',important&&'is-important',question&&'has-question')}>
      <header><time>{label(line.startSeconds)}</time>{important&&<span className="nb-tag nb-tag-important"><Star size={12}/>{uiText("重点")}</span>}{question&&<span className="nb-tag nb-tag-question"><HelpCircle size={12}/>{uiText("疑问")}</span>}</header>
      <p>{text}</p><div className="nb-line-actions">
       <Button size="sm" variant="ghost" aria-pressed={important} aria-label={uiText("标记 {v0} 为重点", {v0: String(label(line.startSeconds))})} onClick={()=>onToggle(line.sequence)}><Star data-icon="inline-start" fill={important?'currentColor':'none'}/>{uiText("重点")}</Button>
       <Button size="sm" variant="ghost" aria-pressed={question} onClick={()=>onQuestion?.(line.sequence)}><HelpCircle data-icon="inline-start"/>{uiText("疑问")}</Button>
       <Button size="sm" variant="ghost" disabled={!notebook.ready||line.status!=='done'} onClick={()=>addNotebookCard(notebook,'text',line.startSeconds,line.text,line.sequence)}><MessageSquare data-icon="inline-start"/>{uiText("批注")}</Button>
       <Button size="sm" variant="ghost" disabled={!notebook.ready||line.status!=='done'} onClick={()=>addNotebookCard(notebook,'ink',line.startSeconds,line.text,line.sequence)}><Pencil data-icon="inline-start"/>{uiText("手写")}</Button>
      </div>
     </div>
     {cards.length>0&&<NotebookCards notebook={notebook} cards={cards} workspaceId={workspaceId} learnerId={learnerId}/>}
    </article>;
   })}</div>
   {!visible.length&&<div className="nb-empty"><BookOpen size={28}/><h3>{uiText("课堂正在开始")}</h3><p>{uiText("转写会出现在这里。你也可以先写下想法。")}</p></div>}
   {filter!=='all'&&!visible.some(line=>markers.some(m=>m.sequence===line.sequence&&m.type===filter))&&<p className="nb-empty">{uiText("还没有标记")}{filter==='important'?uiText("重点"):uiText("疑问")}{uiText("，可以在段落下方添加。")}</p>}
   <footer className="nb-live-footer"><Button variant="outline" size="sm" disabled={!notebook.ready} onClick={()=>addNotebookCard(notebook,'text',currentSeconds)}><MessageSquare data-icon="inline-start"/>{uiText("随手记")}</Button><Button variant="outline" size="sm" disabled={!notebook.ready} onClick={()=>addNotebookCard(notebook,'ink',currentSeconds)}><Pencil data-icon="inline-start"/>{uiText("手写卡片")}</Button><span>{uiText("你的标记，下课后会优先整理")}</span></footer>
   <NotebookCards notebook={notebook} cards={notebook.value.cards.filter(c=>c.sequence===undefined)} workspaceId={workspaceId} learnerId={learnerId}/>
  </section>;
  return <section className="v2-live-transcript" aria-live="polite" aria-label={uiText("实时笔记")}>
    <h2>{uiText("实时笔记")}</h2>
    {status ? <small>{status}</small> : null}
    {visible.length === 0 ? <p>{uiText("开始说话后，笔记会显示在这里")}</p> : visible.map(line => {
      const important = markers.some(marker => marker.type === 'important' && marker.sequence === line.sequence);
      const text = line.status === 'pending' ? '正在转写…' : line.status === 'failed' ? '这一句没转写出来' : line.text;
      return <div className={`v2-live-line${important ? ' is-important' : ''}`} key={line.sequence}>
        <button type="button" aria-pressed={important} aria-label={uiText("标记 {v0} 为重点", {v0: String(label(line.startSeconds))})} onClick={() => onToggle(line.sequence)}><Star size={16} fill={important ? 'currentColor' : 'none'} /></button>
        <p><small>{label(line.startSeconds)}</small> {text}</p>
      </div>;
    })}
  </section>;
}
