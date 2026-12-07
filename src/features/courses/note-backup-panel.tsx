'use client';
import {useUiText} from '@/i18n/text';


import React,{useState} from 'react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {NavigationLink} from '@/components/study/navigation-link';
import {NoteDocument} from './note-document';
import {CourseError} from './common';
import {courseRequest} from './client';
import {downloadFile} from './notebook-ink';
import {notebookMarkdown} from './notebook-export';
import {recoveredNoteBody,type NoteEditBackup} from './note-edit-backups';
import type {CourseArtifact,CourseSource} from './model';

export function NoteBackupPanel({open,onOpenChange,backups,note,courseId,learnerId,onSaved}:{open:boolean;onOpenChange:(open:boolean)=>void;backups:NoteEditBackup[];note:CourseArtifact;courseId:string;learnerId:string;onSaved:()=>void}){
 const uiText = useUiText();

 const [selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[copied,setCopied]=useState<{backupId:string;noteId:string}>();
 const backup=backups.find(copy=>copy.id===selected)??backups[0];
 const body=backup?recoveredNoteBody(backup,backup.body):undefined;
 async function copy(){
  if(!backup||!body||busy)return;setBusy(true);setError('');
  try{
   const saved=await courseRequest<CourseArtifact>(courseId,'artifacts',{kind:'note',title:note.title+'（本机稿副本）',body,creationKey:`recovered-note:${note.id}:${backup.id}`},undefined,learnerId||undefined);
   setCopied({backupId:backup.id,noteId:saved.id});
  }catch(cause){setError((cause as Error).message);}finally{setBusy(false);}
 }
 return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="nb-preview-dialog"><DialogHeader><DialogTitle>{uiText("找回本机稿")}</DialogTitle><DialogDescription>{uiText("更新在线版本前保留的内容，仅存于此设备。")}</DialogDescription></DialogHeader>
  {backups.length>1&&<div className="note-backup-list" aria-label={uiText("本机备份")}>{backups.map(copy=><Button key={copy.id} variant="ghost" aria-pressed={copy.id===backup?.id} onClick={()=>{setSelected(copy.id);setError('');}}>{new Date(copy.savedAt).toLocaleString(uiText.locale)}</Button>)}</div>}
  {backup&&body?<><NoteDocument content={backup.content} presentation={backup.presentation} sources={(body.sources??[]) as CourseSource[]}/><CourseError message={uiText.error(error)}/><div className="note-backup-actions"><Button variant="ghost" onClick={()=>downloadFile(note.title+'（本机稿）.md',notebookMarkdown(note.title,backup.content,{locale:uiText.locale,includeSources:true,sources:(body.sources??[]) as CourseSource[]}),'text/markdown;charset=utf-8')}>{uiText("导出本机稿")}</Button>{copied?.backupId===backup.id?<NavigationLink onClick={onSaved} href={`/courses/${courseId}?tab=notes&note=${copied.noteId}`}>{uiText("打开副本")}</NavigationLink>:<Button disabled={busy} onClick={()=>void copy()}>{busy?uiText("保存中…"):uiText("另存为笔记副本")}</Button>}</div>{copied?.backupId===backup.id&&<p role="status">{uiText("副本已保存，本机备份仍保留。")}</p>}</>:<p>{uiText("此设备暂无本机备份。")}</p>}
 </DialogContent></Dialog>;
}
