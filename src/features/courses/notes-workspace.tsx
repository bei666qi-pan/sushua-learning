'use client';
import {useUiText} from '@/i18n/text';


import React, {useId, useState} from 'react';
import {BookOpen, FileText, List, Plus, Sparkles} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {ActionMenuItem} from '@/components/ui/action-menu';
import {Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {Field, FieldLabel} from '@/components/ui/field';
import {LoadingState} from '@/components/ui/loading-state';
import {Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import type {CourseArtifact, CourseDocument} from './model';

type Props = {
 notes:CourseArtifact[]; note?:CourseArtifact; documents:CourseDocument[];
 busy:boolean; organizing:boolean; error?:string; children:(menuItems:React.ReactNode)=>React.ReactNode; draft?:React.ReactNode;
 menuTriggerRef?:React.RefObject<HTMLButtonElement|null>;
 onGenerate:(documentVersionId?:string)=>Promise<boolean|undefined>;
 onCreate:()=>void; onSelectNote:(id:string)=>void;
 scoped?:boolean;
};

/** Reading stays in one column; choosing a note and generating one are separate tasks. */
export function CourseNotesWorkspace({notes, note, documents, busy, organizing, error, children, draft, onGenerate, onCreate, onSelectNote,scoped=false,menuTriggerRef}:Props) {
 const uiText = useUiText();

 const [directoryOpen, setDirectoryOpen] = useState(false);
 const [sourceId, setSourceId] = useState('all');
 const fieldId = useId();
 const scope = documents.some(d=>d.versionId===sourceId) ? sourceId : 'all';
 const createButton = <Button variant="ghost" disabled={busy} onClick={onCreate}><Plus data-icon="inline-start"/>{uiText("新建空白笔记")}</Button>;
 const noteMenu=<>
  {notes.length>1&&<ActionMenuItem onSelect={()=>setDirectoryOpen(true)}><List/>{uiText("笔记目录")}</ActionMenuItem>}
  <ActionMenuItem disabled={busy} onSelect={onCreate}><Plus/>{uiText("新建空白笔记")}</ActionMenuItem>
 </>;
 const generationForm = <form className="course-note-generation" onSubmit={event=>{event.preventDefault();if(!busy&&!organizing)void onGenerate(scope==='all'?undefined:scope);}}>
  {!(scoped&&documents.length===1)&&<Field><FieldLabel htmlFor={fieldId}>{uiText("笔记来源")}</FieldLabel><Select value={scope} onValueChange={setSourceId} disabled={busy||organizing}><SelectTrigger id={fieldId}><SelectValue/></SelectTrigger><SelectContent><SelectGroup><SelectItem value="all">{uiText("全部资料 ·")}{documents.length} {uiText("份")}</SelectItem>{documents.map(d=><SelectItem key={d.versionId} value={d.versionId}>{d.title}</SelectItem>)}</SelectGroup></SelectContent></Select></Field>}
  <Button type="submit" disabled={busy||organizing||!documents.length}><Sparkles data-icon="inline-start"/>{organizing?uiText("正在整理笔记…"):busy?uiText("正在提交…"):uiText("生成笔记")}</Button>
  {error&&<p role="alert" className="course-note-generation-error">{uiText.error(error)}</p>}
 </form>;

 return <section className="course-notes" aria-label={scoped?uiText("资料笔记"):uiText("笔记")}>
  {draft}
  {note?<>{children(noteMenu)}</>:React.Children.count(draft)>0?null:<div className="course-study-empty">
   {!documents.length&&<div className="course-notes-empty-icon"><BookOpen aria-hidden="true"/></div>}
   {!organizing&&<h2>{uiText("暂无笔记")}</h2>}
   {organizing?<LoadingState ai label={uiText("正在整理笔记…")}/>:documents.length>0?generationForm:null}
   {createButton}
  </div>}
  <Dialog open={directoryOpen} onOpenChange={setDirectoryOpen}><DialogContent className="course-notes-dialog" onCloseAutoFocus={event=>{event.preventDefault();menuTriggerRef?.current?.focus();}}><DialogHeader><DialogTitle>{uiText("笔记目录")}</DialogTitle><DialogDescription className="sr-only">{uiText("选择要阅读或编辑的笔记。")}</DialogDescription></DialogHeader><nav className="course-notes-directory" aria-label={uiText("笔记目录")}>{notes.map(item=><Button variant="ghost" key={item.id} aria-current={item.id===note?.id?'page':undefined} onClick={()=>{onSelectNote(item.id);setDirectoryOpen(false);}}><FileText data-icon="inline-start"/><span>{item.title}</span>{item.id===note?.id&&<small>{uiText("当前")}</small>}</Button>)}</nav></DialogContent></Dialog>
 </section>;
}
