'use client';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useEffect,useRef,useState} from 'react';
import {readDecks,type DeckCreateRequest} from './deck-client';
import {readPendingDeck,submitDurableDeck,reconcileDurableDeck} from './deck-create-session';
import {deleteDeck,renameDeck} from './deck-manage-client';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Search,X,ChevronRight} from 'lucide-react';
import {MoreMenu} from '@/components/study/primitives';
import {notifyReviewChanged} from './review-events';
import {Select,SelectContent,SelectGroup,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription,DialogTrigger} from '@/components/ui/dialog';
import {CardCreatePanel} from './card-create-panel';

type Listing=Awaited<ReturnType<typeof readDecks>>;
type Pending=Omit<DeckCreateRequest,'signal'>;
type Sort='created_desc'|'created_asc';
const button='min-h-11 rounded-xl bg-pine px-5 py-2 text-white disabled:opacity-50';
const danger='min-h-11 rounded-xl bg-red-600 px-5 py-2 text-white disabled:opacity-50';
const ghost='min-h-11 rounded-xl border border-line bg-paper px-4 py-2 text-ink disabled:opacity-50';
export function DeckPanel({workspaceId,reviewsEnabled=false,embedded=false,generation,primaryGeneration=false,toolbar}:{workspaceId:string;reviewsEnabled?:boolean;embedded?:boolean;generation?:React.ReactNode;primaryGeneration?:boolean;toolbar?:React.ReactNode}){
 const uiText = useUiText();

  const [creating,setCreating]=useState(false),[adding,setAdding]=useState<string|null>(null);
  const [listing,setListing]=useState<Listing|null>(null),[pending,setPending]=useState<Pending|null>(null);
  const [title,setTitle]=useState(''),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[safe,setSafe]=useState(false);
  const [keyword,setKeyword]=useState(''),[appliedKeyword,setAppliedKeyword]=useState(''),[sort,setSort]=useState<Sort>('created_desc');
  const [renaming,setRenaming]=useState<string|null>(null),[renameTitle,setRenameTitle]=useState('');
  const [deleting,setDeleting]=useState<string|null>(null),[acting,setActing]=useState(false);
  const learner=useRef<string|undefined>(undefined),request=useRef<AbortController|null>(null);
  const load=useCallback(async(cursor?:string)=>{
    if(request.current)return;
    const controller=new AbortController();request.current=controller;setLoading(true);setError('');setSafe(false);
    if(!cursor){setRenaming(null);setDeleting(null);}
    try{
      const next=await readDecks({workspaceId,learnerId:learner.current,keyword:appliedKeyword,sort,cursor,signal:controller.signal});
      controller.signal.throwIfAborted();learner.current=next.learnerId;
      const recovered=readPendingDeck({workspaceId,learnerId:next.learnerId},window.localStorage);
      setPending(recovered);if(recovered)setTitle(recovered.title);
      setListing(previous=>cursor&&previous?{...next,items:[...previous.items,...next.items.filter(item=>!previous.items.some(old=>old.id===item.id))]}:next);
      setSafe(true);
    }catch(cause){if(!controller.signal.aborted)setError(message(cause));}
    finally{if(request.current===controller)request.current=null;if(!controller.signal.aborted)setLoading(false);}
  },[workspaceId,appliedKeyword,sort]);
  useEffect(()=>{void load();return()=>{request.current?.abort();request.current=null;};},[load]);
  useEffect(()=>{
    function changed(event:StorageEvent){
      if(!learner.current||request.current||event.storageArea!==window.localStorage)return;
      if(event.key!==null&&event.key!==`sushua.deck-pending.v1:${learner.current}:${workspaceId}`)return;
      try{const recovered=readPendingDeck({workspaceId,learnerId:learner.current},window.localStorage);setPending(recovered);if(recovered)setTitle(recovered.title);}
      catch(cause){setSafe(false);setError(message(cause));}
    }
    window.addEventListener('storage',changed);return()=>window.removeEventListener('storage',changed);
  },[workspaceId]);
  useEffect(()=>{
    const changed=(event:Event)=>{if((event as CustomEvent<{workspaceId:string}>).detail?.workspaceId===workspaceId)void load();};
    const refresh=()=>{if(document.visibilityState==='visible')void load();};
    window.addEventListener('sushua:review-changed',changed);window.addEventListener('focus',refresh);
    return()=>{window.removeEventListener('sushua:review-changed',changed);window.removeEventListener('focus',refresh);};
  },[load,workspaceId]);
  async function save(reconcile=false){
    if(request.current||!learner.current||!safe)return;
    const controller=new AbortController();request.current=controller;setSaving(true);setError('');setNotice('');
    let confirmed=false;
    try{
      const ports={storage:window.localStorage,locks:navigator.locks};
      const outcome=reconcile?await reconcileDurableDeck({workspaceId,learnerId:learner.current,signal:controller.signal},ports):
        {status:'saved' as const,...await submitDurableDeck({workspaceId,learnerId:learner.current,title,clientKey:crypto.randomUUID(),signal:controller.signal},ports)};
      controller.signal.throwIfAborted();setPending(null);setTitle('');confirmed=true;
      setNotice(outcome.status==='rejected'?'原请求已被明确拒绝，未创建新卡组。可以修改名称后重新创建。':`${outcome.replayed?'已确认卡组':'已创建卡组'}：${outcome.deck.title}。`);
    }catch(cause){if(!controller.signal.aborted){
      setError(message(cause));
      if(cause instanceof Error&&['learner_identity_changed','not_found'].includes(cause.message))setSafe(false);
      try{const recovered=readPendingDeck({workspaceId,learnerId:learner.current!},window.localStorage);setPending(recovered);if(recovered)setTitle(recovered.title);}
      catch{setSafe(false);}
    }}finally{if(request.current===controller)request.current=null;if(!controller.signal.aborted)setSaving(false);}
    if(confirmed&&!controller.signal.aborted){setCreating(false);notifyReviewChanged(workspaceId);await load();}
  }
  async function rename(deckId:string){
    if(acting||!learner.current||!renameTitle.trim())return;
    setActing(true);setError('');setNotice('');
    try{
      const deck=await renameDeck({workspaceId,learnerId:learner.current,deckId,title:renameTitle});
      setListing(previous=>previous?{...previous,items:previous.items.map(item=>item.id===deckId?{...item,title:deck.title}:item)}:previous);
      setRenaming(null);setNotice(`已重命名为：${deck.title}。`);notifyReviewChanged(workspaceId);
    }catch(cause){setError(message(cause));}
    finally{setActing(false);}
  }
  async function remove(deckId:string){
    if(acting||!learner.current)return;
    setActing(true);setError('');setNotice('');
    try{
      const result=await deleteDeck({workspaceId,learnerId:learner.current,deckId});
      setListing(previous=>previous?{...previous,items:previous.items.filter(item=>item.id!==deckId)}:previous);
      setDeleting(null);notifyReviewChanged(workspaceId);setNotice(`卡组已删除${result.deletedCards?`，同时移除了 ${result.deletedCards} 张闪卡`:''}。`);
    }catch(cause){setError(message(cause));}
    finally{setActing(false);}
  }
  const busy=loading||saving||acting;
  const Container=embedded?'section':'main';
  return <Container className={`flashcard-deck-page ${embedded?'v2-decks-embedded':'mx-auto max-w-3xl px-4 py-8 sm:py-12'}`}>
    {!embedded&&<>
    <a href="/workspaces" className="inline-flex min-h-11 items-center text-pine underline">{uiText("返回学习记录")}</a>
    <h1 className="mt-3 text-3xl font-semibold text-ink">{uiText("卡组管理")}</h1>

    {reviewsEnabled?<a href={`/reviews/${workspaceId}`} className="mt-3 inline-flex min-h-11 items-center text-pine underline">{uiText("复习此资料空间的闪卡")}</a>:null}
    </>}
    {notice?<p role="status" className="mt-5 break-words text-pine">{notice}</p>:null}
    {error?<div role="alert" className="mt-5 rounded-xl border border-line bg-paper p-4"><p>{uiText.error(error)}</p><button type="button" disabled={busy} onClick={()=>void load()} className="mt-2 min-h-11 text-pine underline">{uiText("重新读取卡组")}</button></div>:null}
    {loading?<p role="status" aria-busy="true" className="mt-5">{uiText("正在读取卡组…")}</p>:null}
    {pending?<section aria-label={uiText("待确认卡组")} className="mt-5 rounded-2xl border border-line bg-paper p-5">
      <h2 className="font-medium">{uiText("有一个卡组创建请求尚待确认")}</h2>
      <p className="mt-3 break-words">{uiText("原名称：")}{pending.title}</p>
      <p className="mt-2 text-sm text-ink-soft">{uiText("请先确认上次创建结果，避免重复添加。")}</p>
      <button type="button" disabled={busy||!safe} onClick={()=>void save(true)} className={`mt-4 ${button}`}>{saving?uiText("正在确认…"):uiText("核对原请求")}</button>
    </section>:null}
    <div className="v2-deck-heading"><h2>{uiText("卡组")}</h2><div className="v2-deck-actions">{toolbar}
     {generation&&<Dialog><DialogTrigger asChild><Button variant={primaryGeneration?'default':'outline'}>{uiText("生成闪卡")}</Button></DialogTrigger><DialogContent className="review-generation-dialog"><DialogHeader><DialogTitle>{uiText("生成闪卡")}</DialogTitle><DialogDescription className="sr-only">{uiText("选择课程资料、难度和数量。")}</DialogDescription></DialogHeader>{generation}</DialogContent></Dialog>}
     {safe&&!pending&&<Dialog open={creating} onOpenChange={setCreating}><MoreMenu label={uiText("卡组操作")}><button type="button" onClick={()=>setCreating(true)}>{uiText("新建卡组")}</button></MoreMenu><DialogContent><DialogHeader><DialogTitle>{uiText("新建卡组")}</DialogTitle><DialogDescription className="sr-only">{uiText("输入卡组名称。")}</DialogDescription></DialogHeader><form onSubmit={event=>{event.preventDefault();void save();}} className="review-create-deck">
      <label htmlFor="deck-title" className="block font-medium">{uiText("卡组名称")}</label>
      <input id="deck-title" value={title} onChange={event=>setTitle(event.target.value)} required maxLength={200} disabled={busy} className="mt-3 min-h-11 w-full rounded-xl border border-line bg-paper px-3 text-ink" placeholder={uiText("例如：第一章重点概念")}/>
      {error&&<p role="alert" className="mt-3 text-sm">{uiText.error(error)}</p>}
      <button type="submit" disabled={busy||!title.trim()} className={`mt-4 ${button}`}>{saving?uiText("正在创建…"):uiText("创建卡组")}</button>
    </form></DialogContent></Dialog>}
    </div></div>
    {saving?<p role="status" aria-busy="true" className="mt-4 text-sm text-ink-soft">{uiText("正在保存…")}</p>:null}
    {listing?<section aria-label={uiText("卡组列表")} className="v2-deck-list">
      {(listing.items.length>0||appliedKeyword)&&<div className="v2-deck-filters">
          <form role="search" onSubmit={event=>{event.preventDefault();setAppliedKeyword(keyword.trim());}}>
            <label htmlFor="deck-search" className="sr-only">{uiText("搜索卡组")}</label>
            <div className="v2-deck-search-field">
              <Input id="deck-search" value={keyword} onChange={event=>setKeyword(event.target.value)} maxLength={200} disabled={busy} placeholder={uiText("搜索卡组")}/>
              <Button type="submit" variant="ghost" size="icon" disabled={busy} aria-label={uiText("搜索卡组")}><Search/></Button>
            </div>
            {appliedKeyword?<Button type="button" variant="ghost" size="icon" disabled={busy} aria-label={uiText("清空搜索")} onClick={()=>{setKeyword('');setAppliedKeyword('');}}><X/></Button>:null}
          </form>
          <label htmlFor="deck-sort" className="sr-only">{uiText("排序方式")}</label>
          <Select value={sort} onValueChange={value=>setSort(value as Sort)} disabled={busy}><SelectTrigger id="deck-sort" aria-label={uiText("排序方式")}><SelectValue/></SelectTrigger><SelectContent><SelectGroup><SelectItem value="created_desc">{uiText("最新创建")}</SelectItem><SelectItem value="created_asc">{uiText("最早创建")}</SelectItem></SelectGroup></SelectContent></Select>
      </div>}
      {listing.items.length?<ul className="mt-4 space-y-3">{listing.items.map(deck=><li key={deck.id} className="v2-deck-row">
        <div className="v2-deck-row-main">
          <div className="min-w-0">
            <a href={`/flashcards/${workspaceId}/${deck.id}${embedded?'?from=course':''}`} className="v2-deck-link"><span className="v2-deck-name"><strong>{deck.title}</strong><small>{deck.cardCount!==undefined?uiText("{v0} 张卡片", {v0: String(deck.cardCount)}):''}{deck.dueCount?uiText(" · {v0} 张待复习", {v0: String(deck.dueCount)}):deck.newCount?uiText(" · {v0} 张新卡", {v0: String(deck.newCount)}):''}</small></span><ChevronRight aria-hidden="true"/></a>
          </div>
          {safe?<MoreMenu label={uiText("管理卡组 {v0}", {v0: String(deck.title)})}>
            <button type="button" disabled={busy} onClick={()=>{setDeleting(null);setRenaming(deck.id);setRenameTitle(deck.title);}}>{uiText("重命名")}</button>
            <button type="button" disabled={busy} onClick={()=>setAdding(deck.id)}>{uiText("添加闪卡")}</button>
            <button type="button" disabled={busy} onClick={()=>{setRenaming(null);setDeleting(deleting===deck.id?null:deck.id);}}>{uiText("删除")}</button>
          </MoreMenu>:null}
        </div>
        {adding===deck.id&&<Dialog open onOpenChange={open=>{if(!open)setAdding(null);}}><DialogContent className="review-generation-dialog"><DialogHeader><DialogTitle>{uiText("添加闪卡")}</DialogTitle><DialogDescription className="sr-only">{deck.title}</DialogDescription></DialogHeader><CardCreatePanel workspaceId={workspaceId} deckId={deck.id} learnerId={listing.learnerId} reviewsEnabled={reviewsEnabled}/></DialogContent></Dialog>}
        {renaming===deck.id?<form onSubmit={event=>{event.preventDefault();void rename(deck.id);}} className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-paper p-3">
          <label htmlFor={`rename-${deck.id}`} className="sr-only">{uiText("新卡组名称")}</label>
          <input id={`rename-${deck.id}`} value={renameTitle} onChange={event=>setRenameTitle(event.target.value)} required maxLength={200} disabled={acting}
            className="min-h-11 min-w-0 flex-1 rounded-xl border border-line bg-paper px-3 text-ink"/>
          <button type="submit" disabled={acting||!renameTitle.trim()||renameTitle.trim()===deck.title} className={button}>{acting?uiText("正在保存…"):uiText("保存")}</button>
          <button type="button" disabled={acting} onClick={()=>setRenaming(null)} className={ghost}>{uiText("取消")}</button>
        </form>:null}
        {deleting===deck.id?<div role="alertdialog" aria-label={uiText("确认删除卡组 {v0}", {v0: String(deck.title)})} className="mt-3 rounded-xl border border-red-200 bg-red-50 p-4">
          <p className="font-medium text-red-800">{uiText("确定删除卡组「")}{deck.title}{uiText("」吗？")}</p>
          <p className="mt-2 text-sm text-red-700">{uiText("卡组里的")}{deck.cardCount??0} {uiText("张闪卡会一并删除，删除后无法恢复。")}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={acting} onClick={()=>void remove(deck.id)} className={danger}>{acting?uiText("正在删除…"):uiText("确认删除")}</button>
            <button type="button" disabled={acting} onClick={()=>setDeleting(null)} className={ghost}>{uiText("取消")}</button>
          </div>
        </div>:null}

      </li>)}</ul>:<div className="v2-deck-empty">
        <p>{appliedKeyword?uiText("没有找到名称含「{v0}」的卡组。", {v0: String(appliedKeyword)}):uiText("还没有卡组")}</p>
      </div>}
      {listing.nextCursor?<button type="button" disabled={busy} onClick={()=>void load(listing.nextCursor)} className="mt-4 min-h-11 text-pine underline">{uiText("加载更多卡组")}</button>:null}
    </section>:null}
  </Container>;
}
function message(cause:unknown){
  const code=cause instanceof Error?cause.message:'';
  if(code==='learner_identity_changed')return '登录身份已变化，请返回学习记录确认后重新打开。原请求不会转交给新身份。';
  if(code==='not_found')return '当前身份无权管理此卡组，或卡组已被删除。请重新读取列表。';
  if(code==='deck_title_conflict')return '已有同名卡组。请先核对原请求，确认拒绝后再修改名称。';
  if(code==='deck_request_busy')return '另一个页面正在创建或核对卡组，请等它完成后重新读取。';
  if(code==='deck_lock_unavailable'||code.startsWith('deck_pending_'))return '无法安全读取或保存待确认请求，请检查浏览器存储权限后重新读取。原记录不会被覆盖。';
  if(code==='invalid_deck_request')return '请输入不超过200字的名称，不含控制字符。';
  return '暂时无法确认结果，请重新读取或核对原请求，不要重复创建。';
}
