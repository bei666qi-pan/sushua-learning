'use client';
import {useUiText} from '@/i18n/text';

import React from 'react';
import {Pencil,MessageSquare,X,Plus} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Textarea} from '@/components/ui/textarea';
import {Field,FieldLabel} from '@/components/ui/field';
import {NotebookInk,downloadFile} from './notebook-ink';
import {readNotebookInk} from './notebook-export-client';
import {buildNotebookArchive} from './notebook-export';
import {newNotebookCard,type NotebookCard} from './notebook-model';
import {useNotebook} from './use-notebook';
export type NotebookController=ReturnType<typeof useNotebook>;
function InkCardPaper({notebook,workspaceId,learnerId,cardId}:{notebook:NotebookController;workspaceId:string;learnerId:string;cardId:string}) {
 const uiText = useUiText();

 const [open,setOpen]=React.useState(false);
 return <details className="nb-ink-expand" onToggle={event=>setOpen(event.currentTarget.open)}><summary>{uiText("展开纸面 · 书写 / 画图")}</summary>{open&&<NotebookInk workspaceId={workspaceId} learnerId={learnerId} notebookId={notebook.value.id} cardId={cardId}/>}</details>;
}
export function notebookTime(seconds:number){return `${Math.floor(seconds/60)}:${Math.floor(seconds%60).toString().padStart(2,'0')}`;}
export function addNotebookCard(notebook:NotebookController,kind:NotebookCard['kind'],seconds:number,quote='',sequence?:number) {
 notebook.update([...notebook.value.cards,newNotebookCard({id:crypto.randomUUID(),kind,seconds,quote,...(sequence===undefined?{}:{sequence})})]);
}
export function NotebookCards({notebook,cards,workspaceId,learnerId,showQuote=false}:{notebook:NotebookController;cards:NotebookCard[];workspaceId:string;learnerId:string;showQuote?:boolean}) {
 const uiText = useUiText();

 return <div className="nb-cards">{cards.map(card=><section key={card.id} className={`nb-card nb-card-${card.kind}`}>
  <header><span>{card.kind==='ink'?<Pencil size={14}/>:<MessageSquare size={14}/>} {card.kind==='ink'?uiText("手写笔记"):uiText("我的理解")}</span><small>{notebookTime(card.seconds)}</small>{card.kind==='text'&&<Button size="icon" variant="ghost" aria-label={uiText("删除个人笔记：{v0}", {v0: String(notebookTime(card.seconds))})} onClick={()=>notebook.update(notebook.value.cards.filter(c=>c.id!==card.id))}><X/></Button>}</header>
  {showQuote&&card.quote&&<details className="nb-original"><summary>{uiText("对应原文")}</summary><p>{card.quote}</p></details>}
  {card.kind==='text'?<Field><FieldLabel htmlFor={`nb-card-${card.id}`} className="sr-only">{uiText("我的理解")}</FieldLabel><Textarea id={`nb-card-${card.id}`} placeholder={uiText("用自己的话记下来…")} maxLength={2000} value={card.text} onChange={e=>notebook.update(notebook.value.cards.map(c=>c.id===card.id?{...c,text:e.target.value}:c))}/></Field>:<InkCardPaper notebook={notebook} workspaceId={workspaceId} learnerId={learnerId} cardId={card.id}/>}
 </section>)}</div>;
}
export function NotebookPersonal({notebook,workspaceId,learnerId,quote='',seconds=0,title='批注'}:{title?:string;notebook:NotebookController;workspaceId:string;learnerId:string;quote?:string;seconds?:number}) {
 const uiText = useUiText();

 return <section className="nb-personal"><header><h3>{uiText(title)}</h3><div className="nb-add-actions"><Button size="sm" variant="outline" disabled={!notebook.ready} onClick={()=>addNotebookCard(notebook,'text',seconds,quote)}><Plus data-icon="inline-start"/>{uiText("便签")}</Button><Button size="sm" variant="outline" disabled={!notebook.ready} onClick={()=>addNotebookCard(notebook,'ink',seconds,quote)}><Pencil data-icon="inline-start"/>{uiText("手写")}</Button></div></header>
  {notebook.error&&<p role="alert" className="nb-error">{notebook.error}</p>}
  <NotebookRecovery notebook={notebook} workspaceId={workspaceId} learnerId={learnerId}/>
  <NotebookCards notebook={notebook} cards={notebook.value.cards} workspaceId={workspaceId} learnerId={learnerId} showQuote/>
  {notebook.value.cards.length>0&&<p role="status" className="nb-save-status">{notebook.status}</p>}
 </section>;
}
export function NotebookRecovery({notebook,workspaceId,learnerId}:{notebook:NotebookController;workspaceId:string;learnerId:string}) {
 const uiText = useUiText();

 const [error,setError]=React.useState('');
 if(!notebook.conflict)return null;
 return <div className="nb-recovery"><p>{uiText("当前草稿仍在此设备，先下载备份，再加载在线批注。")}</p><Button size="sm" variant="outline" onClick={()=>{void readNotebookInk(workspaceId,learnerId,notebook.value).then(ink=>{const bytes=buildNotebookArchive('批注草稿',{type:'doc',content:[]},notebook.value.cards,ink);downloadFile('批注草稿.zip',new Uint8Array(bytes).buffer,'application/zip');}).catch(cause=>setError((cause as Error).message));}}>{uiText("下载批注草稿")}</Button><Button size="sm" variant="ghost" onClick={()=>{if(window.confirm('请确认已下载草稿。加载在线版本会替换此设备上的文字批注草稿，手写笔迹仍保留。'))void notebook.reloadOnline().catch(cause=>setError((cause as Error).message));}}>{uiText("加载在线批注")}</Button>{error&&<p role="alert">{uiText.error(error)}</p>}</div>;
}

export function ClassroomPersonalNotebook({workspaceId,learnerId,id}:{workspaceId:string;learnerId:string;id:string}){
 const uiText = useUiText();

 const notebook=useNotebook(workspaceId,learnerId,id);
 return <NotebookPersonal notebook={notebook} workspaceId={workspaceId} learnerId={learnerId} title={uiText("个人笔记")}/>;
}
