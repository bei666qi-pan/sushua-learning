'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useRef} from 'react';
import {EditorContent,useEditor,type Editor} from '@tiptap/react';
import type {NoteNode} from './model';
import {noteClientExtensions} from './note-visual-view';
import type {ChapterEditSession} from './note-chapter-edit';

export function NoteChapterEditor({session,selection,onReady,onChange,onSelection,onComposition,onSave}:{session:ChapterEditSession;selection?:{from:number;to:number};onReady:(editor:Editor|null)=>void;onChange:(content:NoteNode)=>void;onSelection:(from:number,to:number,text:string)=>void;onComposition:(composing:boolean)=>void;onSave:()=>void}){
 const uiText=useUiText();
 const callbacks=useRef({onReady,onChange,onSelection,onComposition,onSave});callbacks.current={onReady,onChange,onSelection,onComposition,onSave};
 const editor=useEditor({
  extensions:noteClientExtensions().map(extension=>extension.name==='starterKit'?extension.configure({link:{openOnClick:false}}):extension),
  immediatelyRender:false,content:session.content,
  editorProps:{attributes:{'aria-label':uiText('课程笔记编辑器'),class:'v2-note-editor note-document'},handleDOMEvents:{compositionstart:()=>{callbacks.current.onComposition(true);return false;},compositionend:()=>{queueMicrotask(()=>callbacks.current.onComposition(false));return false;},keydown:(_view,event)=>{if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='s'){event.preventDefault();callbacks.current.onSave();return true;}return false;}}},
  onUpdate:({editor})=>callbacks.current.onChange(editor.getJSON() as NoteNode),
  onSelectionUpdate:({editor})=>{const {from,to}=editor.state.selection;callbacks.current.onSelection(from,to,editor.state.doc.textBetween(from,to,' ').slice(0,2000));},
 });
 useEffect(()=>{
  if(!editor)return;callbacks.current.onReady(editor);
  const size=editor.state.doc.content.size,from=Math.max(1,Math.min(selection?.from??1,Math.max(1,size-1))),to=Math.max(from,Math.min(selection?.to??from,Math.max(1,size-1)));
  editor.commands.setTextSelection({from,to});editor.commands.focus(undefined,{scrollIntoView:false});
  return()=>{callbacks.current.onReady(null);};
 // This instance belongs to one frozen edit session; autosave never resets its history.
 },[editor,session,selection]);
 return <EditorContent editor={editor}/>;
}
