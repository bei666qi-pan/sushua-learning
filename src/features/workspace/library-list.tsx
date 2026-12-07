'use client';
import {useUiText} from '@/i18n/text';

import dynamic from 'next/dynamic';
const QuestionFlashcardDialog=dynamic(()=>import('../learning/question-flashcard-dialog').then(m=>m.QuestionFlashcardDialog));
import React,{useEffect,useId,useState,useRef} from 'react';
import Link from 'next/link';
import {Icon} from '@/components/study/icon';
import {MoreMenu,EmptyState} from '@/components/study/primitives';
import {combineLibrary,filterLibrary,type LibraryItem} from './library-model';
import type {StudyCapabilities} from './study-capabilities';
import type {WorkspaceListItem} from './client';
import {WorkspacePublicationPanel} from '@/features/public-banks/workspace-publication-panel';
import {useStudyLibrary} from './use-study-library';
export function LibraryList({capabilities,workspaces,onClaim,claimingId,compact=false}:{capabilities:StudyCapabilities;workspaces?:WorkspaceListItem[];onClaim?:(id:string)=>void;claimingId?:string;compact?:boolean}){
 const uiText = useUiText();

 const [cardTarget,setCardTarget]=useState<LibraryItem>();
 const [publicationTarget,setPublicationTarget]=useState<LibraryItem|null>(null);
 const library=useStudyLibrary(capabilities.library);const id=useId();
 const [query,setQuery]=useState(''),[kind,setKind]=useState<'all'|'workspace'|'bank'>('all');
 const restored=useRef(false),restoreScroll=useRef(0);
 const [ready,setReady]=useState(false);const scope=compact?'home':'library';
 useEffect(()=>{try{const saved=JSON.parse(sessionStorage.getItem(`sushua:library-view:${scope}`)??'null');if(saved){restoreScroll.current=typeof saved.scroll==='number'?saved.scroll:0;setQuery(typeof saved.query==='string'?saved.query:'');if(['all','workspace','bank'].includes(saved.kind))setKind(saved.kind);}}catch{}setReady(true);},[scope]);
 useEffect(()=>{if(!ready)return;const save=()=>{try{sessionStorage.setItem(`sushua:library-view:${scope}`,JSON.stringify({query,kind,scroll:window.scrollY}));}catch{}};window.addEventListener('scroll',save,{passive:true});return()=>window.removeEventListener('scroll',save);},[query,kind,ready,scope]);
 useEffect(()=>{if(!ready||library.loading||restored.current)return;restored.current=true;const frame=requestAnimationFrame(()=>window.scrollTo(0,restoreScroll.current));return()=>cancelAnimationFrame(frame);},[ready,library.loading]);
 useEffect(()=>{if(!ready)return;try{sessionStorage.setItem(`sushua:library-view:${scope}`,JSON.stringify({query,kind,scroll:restoreScroll.current}));}catch{}},[query,kind,ready,scope]);
 const items=combineLibrary(workspaces??library.items,library.banks);const found=filterLibrary(items,query,kind);const visible=compact?found.slice(0,6):found;
 function primary(item:LibraryItem){if(item.kind==='bank')return `/b/${encodeURIComponent(item.id)}`;if(capabilities.practice)return `/learn/${item.id}${item.documentVersionId?`?document=${item.documentVersionId}`:""}`;if(capabilities.reviews)return `/reviews/${item.id}`;if(capabilities.cards)return `/flashcards/${item.id}`;return capabilities.uploads?`/upload?workspace=${item.id}`:null;}
 const workspaceStatus=(item:LibraryItem)=>{
  if((item.readyCount??0)>0&&['waiting','running'].includes(item.processingState??''))return uiText('{v0} 道题 · 继续整理',{v0:item.readyCount??0});
  if(['waiting','running'].includes(item.processingState??''))return uiText('正在后台整理');
  if(/budget|quota/.test(item.processingError??''))return uiText('本次预算已达上限');
  if(['rate_limited','ai_queued'].includes(item.processingError??''))return uiText('当前并发较高');
  return uiText('{v0} 道题',{v0:item.readyCount??0});
 };
 return <section className="library-section" aria-labelledby={`${id}-title`}>
  {cardTarget&&<QuestionFlashcardDialog workspaceId={cardTarget.id} title={cardTarget.title} onClose={()=>{setCardTarget(undefined);library.reload();}}/>}
  <div className="library-toolbar"><h2 className={compact?undefined:"sr-only"} id={`${id}-title`}>{compact?uiText("最近学习"):uiText("学习记录")}</h2>{!compact&&<div className="filter-tabs" aria-label={uiText("学习内容类型")}>{([['all','全部'],['workspace','我上传的'],['bank','已保存题库']] as const).map(([value,label])=><button key={value} type="button" aria-pressed={kind===value} onClick={()=>setKind(value)}>{uiText(label)}</button>)}</div>}<div className="library-controls">{!compact&&<label className="search-input"><Icon name="search"/><span className="sr-only">{uiText("搜索学习内容")}</span><input value={query} onChange={event=>setQuery(event.target.value)} placeholder={uiText("搜索学习内容")} type="search"/></label>}{compact&&<Link href="/workspaces" className="study-text-link">{uiText("查看全部")}</Link>}</div></div>

  {library.loading&&!workspaces?<div className="library-loading" role="status">{uiText("正在读取你的学习资料…")}</div>:null}
  {library.error&&!workspaces&&<EmptyState error title={uiText("学习记录暂时无法读取")} description={library.error}><button className="study-outline-button" onClick={library.reload}>{uiText("重新加载")}</button></EmptyState>}
  {library.bankError&&<p role="status">{library.bankError} <button className="study-text-link min-h-11" onClick={library.retryBanks}>{uiText("重试")}</button></p>}
  {visible.length>0?<ul className="library-list">{visible.map(item=><li key={item.key}><Icon name={item.kind==='workspace'?'book':'file'}/><div className="library-item-name"><h3>{item.title}</h3><span className="mobile-item-meta">{item.kind==='bank'?uiText("{v0} 题 · 已保存题库", {v0: String(item.count??0)}):workspaceStatus(item)}</span></div><span className="library-kind">{item.kind==='workspace'?workspaceStatus(item):uiText("题库")}</span><div className="library-item-actions">{primary(item)?<Link href={primary(item)!} className="study-text-link library-primary-link">{uiText("继续学习")}<Icon name="arrow"/></Link>:<span className="text-sm text-ink-soft">{uiText("学习服务暂未开放")}</span>}<MoreMenu label={uiText("{v0}的更多操作", {v0: String(item.title)})}>
   {item.kind==='workspace'?<><button onClick={()=>setPublicationTarget(item)}>{uiText("发布到题库广场")}</button>{capabilities.cards&&(item.readyCount??0)>0&&<button type="button" onClick={()=>setCardTarget(item)}>{uiText("生成闪卡")}</button>}{capabilities.uploads&&<Link href={`/upload?workspace=${item.id}&action=add`}>{uiText("添加资料")}</Link>}{capabilities.reviews&&(item.cardCount??0)>0&&<Link href={`/reviews/${item.id}`}>{uiText("复习闪卡")}</Link>}{capabilities.cards&&<Link href={`/flashcards/${item.id}`}>{uiText("卡组管理")}</Link>}{capabilities.wrong&&<Link href={`/wrong-questions/${item.id}`}>{uiText("错题重练")}</Link>}{onClaim&&<button disabled={claimingId===item.id} onClick={()=>onClaim(item.id)}>{claimingId===item.id?uiText("正在保存…"):uiText("保存到当前账号")}</button>}</>:<><Link href={`/b/${encodeURIComponent(item.id)}/manage`}>{uiText("分享与管理")}</Link><button onClick={()=>library.removeBank(item.id)}>{uiText("从本机列表移除")}</button></>}
  </MoreMenu></div></li>)}</ul>:!library.loading&&!library.error&&!library.bankError?<EmptyState title={items.length?uiText("没有找到匹配的资料"):uiText("还没有学习资料")} description={items.length?uiText("试试其他关键词，或切换资料类型。"):compact?uiText("上传后的资料会出现在这里。"):uiText("上传资料后即可开始学习。")}>{items.length?<button className="study-outline-button" onClick={()=>{setQuery('');setKind('all');}}>{uiText("清除筛选")}</button>:compact?null:<><Link className="study-button" href={'/upload'}>{uiText("上传资料")}</Link></>}</EmptyState>:null}
 {publicationTarget&&<WorkspacePublicationPanel workspaceId={publicationTarget.id} title={publicationTarget.title} onClose={()=>setPublicationTarget(null)}/>}
 </section>;
}
