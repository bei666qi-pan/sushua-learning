'use client';
import {useUiText} from '@/i18n/text';


import React,{useRef,useState} from 'react';
import {useEditorState,type Editor} from '@tiptap/react';
import type {SelectionBookmark} from '@tiptap/pm/state';
import {Bold,Italic,Highlighter,List,ListOrdered,Quote,Link2,Undo2,Redo2,MoreHorizontal} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {ActionMenu,ActionMenuItem} from '@/components/ui/action-menu';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {Field,FieldLabel} from '@/components/ui/field';
import {Input} from '@/components/ui/input';
import {Select,SelectTrigger,SelectValue,SelectContent,SelectGroup,SelectItem} from '@/components/ui/select';
import {useHighlightBrush} from './use-highlight-brush';
import {noteSaveLabels,type NoteSaveState} from './note-edit-backups';

export function NoteEditToolbar({editor,title,saveState,busy,retryLabel='重试保存',onDone,onRetry}:{retryLabel?:string;editor:Editor|null;title:string;saveState:NoteSaveState;busy:boolean;onDone:()=>void;onRetry:()=>void}){
 const uiText = useUiText();

 const highlight=useHighlightBrush(editor,busy);
 const [linkOpen,setLinkOpen]=useState(false),[href,setHref]=useState(''),[linkError,setLinkError]=useState(''),[editingLink,setEditingLink]=useState(false);
 const bookmark=useRef<SelectionBookmark|undefined>(undefined),linkApplied=useRef(false);
 const state=useEditorState({editor,selector:({editor:e})=>e&&!e.isDestroyed?{
  bold:e.isActive('bold'),italic:e.isActive('italic'),highlight:e.isActive('highlight'),bullet:e.isActive('bulletList'),ordered:e.isActive('orderedList'),quote:e.isActive('blockquote'),link:e.isActive('link'),
  style:e.isActive('heading')?String(e.getAttributes('heading').level):'paragraph',undo:e.can().undo(),redo:e.can().redo(),
  canBold:e.can().toggleBold(),canItalic:e.can().toggleItalic(),canHighlight:e.can().toggleHighlight(),canBullet:e.can().toggleBulletList(),canOrdered:e.can().toggleOrderedList(),canQuote:e.can().toggleBlockquote(),
  canParagraph:e.can().setParagraph(),canHeading:[1,2,3].map(level=>e.can().setHeading({level:level as 1|2|3})),
 }:null});
 const focus=()=>editor&&!editor.isDestroyed?editor.chain().focus(undefined,{scrollIntoView:false}):undefined;
 function returnFocus(event:Event){if(document.querySelector('[role="dialog"]'))return;event.preventDefault();focus()?.run();}
 function openLink(){if(!editor)return;bookmark.current=editor.state.selection.getBookmark();linkApplied.current=false;setEditingLink(editor.isActive('link'));setHref(editor.getAttributes('link').href??'');setLinkError('');setLinkOpen(true);}
 function restoreSelection(){
  if(!editor||editor.isDestroyed)return;
  try{const selection=bookmark.current?.resolve(editor.state.doc);if(selection)editor.view.dispatch(editor.state.tr.setSelection(selection));}catch{/* Retain the current valid selection. */}
  editor.commands.focus(undefined,{scrollIntoView:false});
 }
 function applyLink(){
  if(!editor||editor.isDestroyed)return;
  const input=href.trim();let address=input;
  try{if(!input)throw Error();address=new URL(/^[a-z][a-z\d+.-]*:/i.test(input)?input:`https://${input}`).href;if(/\s/.test(input)||!editor.can().setLink({href:address}))throw Error();}
  catch{setLinkError('请输入有效的链接地址。');return;}
  restoreSelection();
  const chain=editor.chain();
  const ok=editingLink?chain.extendMarkRange('link').setLink({href:address}).run():editor.state.selection.empty?chain.insertContent({type:'text',text:input,marks:[{type:'link',attrs:{href:address}}]}).command(({tr})=>{tr.removeStoredMark(editor.schema.marks.link);return true;}).run():chain.setLink({href:address}).run();
  if(ok){linkApplied.current=true;setLinkOpen(false);}else setLinkError('当前位置无法添加链接，请选择正文后重试。');
 }
 const toggles=[
  {label:'加粗',Icon:Bold,active:state?.bold,enabled:state?.canBold,run:()=>focus()?.toggleBold().run()},
  {label:'斜体',Icon:Italic,active:state?.italic,enabled:state?.canItalic,run:()=>focus()?.toggleItalic().run()},
  {label:'高亮',Icon:Highlighter,active:highlight.armed||state?.highlight,enabled:state?.canHighlight,run:highlight.toggle},
 ];
 const secondary=[
  {label:'无序列表',Icon:List,active:state?.bullet,enabled:state?.canBullet,run:()=>focus()?.toggleBulletList().run()},
  {label:'有序列表',Icon:ListOrdered,active:state?.ordered,enabled:state?.canOrdered,run:()=>focus()?.toggleOrderedList().run()},
  {label:'引用',Icon:Quote,active:state?.quote,enabled:state?.canQuote,run:()=>focus()?.toggleBlockquote().run()},
 ];
 return <div className="note-edit-toolbar" aria-label={uiText("笔记编辑工具")}>
  <div className="note-edit-top">
   <div className="note-edit-context"><span className="note-edit-title" title={title}>{title}</span><span className="note-edit-status" data-state={saveState} role="status" aria-live="polite">{uiText(noteSaveLabels[saveState])}</span></div>
   {saveState==='failed'&&<Button variant="ghost" disabled={busy} onClick={onRetry}>{uiText(retryLabel)}</Button>}
   <Button className="note-edit-done" aria-label={uiText("完成编辑")} disabled={!editor||busy} onClick={onDone}>{busy?uiText("请稍候…"):uiText("完成编辑")}</Button>
  </div>
  <div className="note-edit-format">
   <div className="note-edit-format-scroll" role="group" aria-label={uiText("文字格式")}>
    <Select value={state?.style??'paragraph'} disabled={!editor||busy} onValueChange={value=>{if(value==='paragraph')focus()?.setParagraph().run();else focus()?.setHeading({level:Number(value) as 1|2|3}).run();}}>
     <SelectTrigger aria-label={uiText("文字样式")} className="note-edit-style"><SelectValue>{state?.style&&state.style!=='paragraph'?uiText("标题 {v0}", {v0: String(state.style)}):uiText("正文")}</SelectValue></SelectTrigger><SelectContent className="note-edit-style-menu" onCloseAutoFocus={returnFocus}><SelectGroup><SelectItem value="paragraph" disabled={!state?.canParagraph}>{uiText("正文")}</SelectItem>{[1,2,3].map(level=><SelectItem key={level} value={String(level)} disabled={!state?.canHeading[level-1]}><span className={`note-edit-heading-preview level-${level}`}>{uiText("标题")}{level}</span></SelectItem>)}</SelectGroup></SelectContent>
    </Select>
    {toggles.map(({label,Icon,active,enabled,run})=><Button key={label} variant="ghost" aria-label={uiText(label)} aria-pressed={!!active} disabled={!enabled||busy} onMouseDown={e=>e.preventDefault()} onClick={run}><Icon/>{uiText(label)}</Button>)}
    <ActionMenu onCloseAutoFocus={returnFocus} trigger={<Button variant="ghost" aria-label={uiText("更多格式")} disabled={!editor||busy}><MoreHorizontal/><span>{uiText("更多格式")}</span></Button>}>{secondary.map(({label,Icon,active,enabled,run})=><ActionMenuItem key={label} disabled={!enabled} data-active={active||undefined} onSelect={run}><Icon/>{uiText(label)}</ActionMenuItem>)}<ActionMenuItem data-active={state?.link||undefined} onSelect={openLink}><Link2/>{uiText("编辑链接")}</ActionMenuItem></ActionMenu>
   </div>
   <div className="note-edit-history" role="group" aria-label={uiText("编辑历史")}>
    <Button variant="ghost" size="icon" aria-label={uiText("撤销")} title={uiText("撤销 · Ctrl/⌘ Z")} disabled={!editor||!state?.undo||busy} onMouseDown={e=>e.preventDefault()} onClick={()=>focus()?.undo().run()}><Undo2/></Button>
    <Button variant="ghost" size="icon" aria-label={uiText("重做")} title={uiText("重做 · Ctrl/⌘ Shift Z")} disabled={!editor||!state?.redo||busy} onMouseDown={e=>e.preventDefault()} onClick={()=>focus()?.redo().run()}><Redo2/></Button>
   </div>
  </div>
  <Dialog open={linkOpen} onOpenChange={setLinkOpen}><DialogContent className="note-edit-link-dialog" onCloseAutoFocus={event=>{event.preventDefault();if(linkApplied.current)focus()?.run();else restoreSelection();}}><DialogHeader><DialogTitle>{editingLink?uiText("编辑链接"):uiText("添加链接")}</DialogTitle><DialogDescription className="sr-only">{uiText("为选中文字添加链接；未选中文字时插入网址。")}</DialogDescription></DialogHeader><form onSubmit={event=>{event.preventDefault();applyLink();}}><Field><FieldLabel htmlFor="note-link-url">{uiText("链接地址")}</FieldLabel><Input id="note-link-url" value={href} onChange={event=>{setHref(event.target.value);setLinkError('');}} placeholder="https://" autoComplete="url" aria-invalid={!!linkError} aria-describedby={linkError?'note-link-error':undefined}/></Field>{linkError&&<p id="note-link-error" role="alert">{uiText.error(linkError)}</p>}<div className="note-edit-link-actions">{editingLink&&<Button type="button" variant="ghost" onClick={()=>{restoreSelection();editor?.chain().extendMarkRange('link').unsetLink().run();linkApplied.current=true;setLinkOpen(false);}}>{uiText("移除链接")}</Button>}<Button type="button" variant="ghost" onClick={()=>setLinkOpen(false)}>{uiText("取消")}</Button><Button type="submit">{editingLink?uiText("保存链接"):uiText("插入链接")}</Button></div></form></DialogContent></Dialog>
 </div>;
}
