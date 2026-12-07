'use client';
import {useUiText} from '@/i18n/text';

import {FlashcardText} from './flashcard-text';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {readDecks} from './deck-client';
import type {FlashcardDeckSummary} from './deck-read-module';
import type {FlashcardDeckDetail} from './deck-manage-module';
import type {FlashcardListItem} from './card-list-module';
import {deleteDeck,deleteCards,exportDeck,importCards,moveCards,readDeckCards,readDeckDetail,renameDeck,updateCard} from './deck-manage-client';
import {parseDeckCsv,type CsvParseResult} from './deck-csv';
import {CardCreatePanel} from './card-create-panel';
import {MoreMenu} from '@/components/study/primitives';
import {notifyReviewChanged} from './review-events';
import {ArrowLeft,Plus} from 'lucide-react';
import {Select,SelectContent,SelectGroup,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';

const button='min-h-11 rounded-xl bg-pine px-5 py-2 text-white disabled:opacity-50';
const danger='min-h-11 rounded-xl bg-red-600 px-5 py-2 text-white disabled:opacity-50';
const ghost='min-h-11 rounded-xl border border-line bg-paper px-4 py-2 text-ink disabled:opacity-50';
const input='min-h-11 rounded-xl border border-line bg-paper px-3 text-ink disabled:opacity-50';

export function DeckDetailPanel({workspaceId,deckId,reviewsEnabled=false,fromCourse=false}:{workspaceId:string;deckId:string;reviewsEnabled?:boolean;fromCourse?:boolean}){
 const uiText = useUiText();

  const [learner,setLearner]=useState<string|null>(null),[targets,setTargets]=useState<FlashcardDeckSummary[]>([]);
  const [detail,setDetail]=useState<FlashcardDeckDetail|null>(null);
  const [cards,setCards]=useState<FlashcardListItem[]>([]),[nextCursor,setNextCursor]=useState<string|undefined>(undefined);
  const [keyword,setKeyword]=useState(''),[appliedKeyword,setAppliedKeyword]=useState('');
  const [loading,setLoading]=useState(true),[loadingMore,setLoadingMore]=useState(false),[acting,setActing]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState('');
  const [cardsError,setCardsError]=useState(''),[cardsLoading,setCardsLoading]=useState(false),[revision,setRevision]=useState(0);
  const cardsRequest=useRef<AbortController|null>(null);
  const backHref=fromCourse?`/courses/${workspaceId}?tab=cards&mode=flashcards`:`/flashcards/${workspaceId}`;
  const [selected,setSelected]=useState<Set<string>>(new Set());
  const [editing,setEditing]=useState<{id:string;front:string;back:string}|null>(null);
  const [confirmCard,setConfirmCard]=useState<string|null>(null),[confirmBatch,setConfirmBatch]=useState(false);
  const [confirmDeck,setConfirmDeck]=useState(false),[renamingDeck,setRenamingDeck]=useState(false),[deckTitle,setDeckTitle]=useState('');
  const [moveOpen,setMoveOpen]=useState(false),[moveTarget,setMoveTarget]=useState('');
  const [addingCard,setAddingCard]=useState(false);
  const [importing,setImporting]=useState<(CsvParseResult&{fileName:string})|null>(null);
  const request=useRef<AbortController|null>(null),fileInput=useRef<HTMLInputElement|null>(null);

  const loadCards=useCallback(async(who:string,kw:string,cursor?:string)=>{
    cardsRequest.current?.abort();
    const controller=new AbortController();cardsRequest.current=controller;
    setCardsLoading(true);setCardsError('');
    try{
      const result=await readDeckCards({workspaceId,deckId,learnerId:who,keyword:kw,cursor,limit:20,signal:controller.signal});
      controller.signal.throwIfAborted();
      setCards(previous=>cursor?[...previous,...result.items.filter(item=>!previous.some(old=>old.id===item.id))]:result.items);
      setNextCursor(result.nextCursor);
    }catch(cause){if(!controller.signal.aborted)setCardsError(cause instanceof Error&&cause.message==='deck_unavailable'?'卡片列表暂时无法读取，请重试。':message(cause));}
    finally{if(!controller.signal.aborted)setCardsLoading(false);}
  },[workspaceId,deckId]);

  useEffect(()=>{
    const controller=new AbortController();request.current=controller;
    setLoading(true);setError('');setDetail(null);setCards([]);setNextCursor(undefined);setSelected(new Set());setAppliedKeyword('');setKeyword('');
    (async()=>{
      try{
        const decks=await readDecks({workspaceId,limit:100,signal:controller.signal});
        controller.signal.throwIfAborted();
        const who=decks.learnerId;setLearner(who);setTargets(decks.items.filter(item=>item.id!==deckId));
        void loadCards(who,'');
        const info=await readDeckDetail({workspaceId,deckId,learnerId:who,signal:controller.signal});
        controller.signal.throwIfAborted();setDetail(info);setDeckTitle(info.title);
      }catch(cause){if(!controller.signal.aborted)setError(message(cause));}
      finally{if(!controller.signal.aborted)setLoading(false);}
    })();
    return()=>{controller.abort();cardsRequest.current?.abort();if(request.current===controller)request.current=null;};
  },[workspaceId,deckId,loadCards,revision]);

  async function guard(action:()=>Promise<void>){
    if(acting)return;setActing(true);setError('');setNotice('');
    try{await action();notifyReviewChanged(workspaceId);}catch(cause){setError(message(cause));}finally{setActing(false);}
  }
  async function refresh(who:string){
    const [info]=await Promise.all([readDeckDetail({workspaceId,deckId,learnerId:who}),loadCards(who,appliedKeyword)]);
    setDetail(info);setSelected(new Set());
  }

  const saveRename=()=>guard(async()=>{
    const deck=await renameDeck({workspaceId,learnerId:learner!,deckId,title:deckTitle});
    setDetail(previous=>previous?{...previous,title:deck.title}:previous);setRenamingDeck(false);setNotice(`已重命名为：${deck.title}。`);
  });
  const removeDeck=()=>guard(async()=>{
    await deleteDeck({workspaceId,learnerId:learner!,deckId});
    window.location.assign(backHref);
  });
  const saveCard=()=>guard(async()=>{
    const card=await updateCard({workspaceId,learnerId:learner!,cardId:editing!.id,front:editing!.front,back:editing!.back});
    setCards(previous=>previous.map(item=>item.id===card.id?{...item,...card}:item));setEditing(null);setNotice('卡片已保存为新版本。');
  });
  const removeCard=(id:string)=>guard(async()=>{
    await deleteCards({workspaceId,learnerId:learner!,cardIds:[id]});
    setCards(previous=>previous.filter(item=>item.id!==id));setConfirmCard(null);
    setDetail(previous=>previous?{...previous,cardCount:Math.max(0,previous.cardCount-1)}:previous);setNotice('卡片已删除。');
  });
  const removeBatch=()=>guard(async()=>{
    const ids=[...selected];
    const result=await deleteCards({workspaceId,learnerId:learner!,cardIds:ids});
    setCards(previous=>previous.filter(item=>!selected.has(item.id)));setConfirmBatch(false);
    setDetail(previous=>previous?{...previous,cardCount:Math.max(0,previous.cardCount-result.affected)}:previous);
    setSelected(new Set());setNotice(`已删除 ${result.affected} 张卡片。`);
  });
  const moveBatch=()=>guard(async()=>{
    const ids=[...selected];
    const result=await moveCards({workspaceId,learnerId:learner!,cardIds:ids,targetDeckId:moveTarget});
    const name=targets.find(item=>item.id===moveTarget)?.title??'';
    setCards(previous=>previous.filter(item=>!selected.has(item.id)));setMoveOpen(false);setMoveTarget('');
    setDetail(previous=>previous?{...previous,cardCount:Math.max(0,previous.cardCount-result.affected)}:previous);
    setSelected(new Set());setNotice(`已把 ${result.affected} 张卡片移动到「${name}」。`);
  });
  const runImport=()=>guard(async()=>{
    const result=await importCards({workspaceId,learnerId:learner!,deckId,cards:importing!.rows});
    setImporting(null);if(fileInput.current)fileInput.current.value='';
    await refresh(learner!);
    setNotice(`导入完成：新建 ${result.created} 张${result.skipped?`，跳过重复 ${result.skipped} 张`:''}。`);
  });
  const runExport=()=>guard(async()=>{
    const blob=await exportDeck({workspaceId,learnerId:learner!,deckId});
    const url=URL.createObjectURL(blob),anchor=document.createElement('a');
    anchor.href=url;anchor.download=`${detail?.title??'卡组'}.csv`;anchor.click();URL.revokeObjectURL(url);
    setNotice('已导出 CSV 文件。');
  });
  function pickFile(file:File|undefined){
    if(!file)return;setError('');
    if(file.size>1048576){setError('文件超过 1MB，请拆分后再导入。');return;}
    const reader=new FileReader();
    reader.onload=()=>{
      const result=parseDeckCsv(String(reader.result??''));
      if(!result.rows.length){setError(result.errors[0]?`没有可导入的内容：第 ${result.errors[0].line} 行${result.errors[0].reason}。`:'没有可导入的内容，请检查文件格式（两列：正面,背面）。');return;}
      setImporting({...result,fileName:file.name});
    };
    reader.onerror=()=>setError('无法读取文件，请重试。');
    reader.readAsText(file,'utf-8');
  }
  function toggle(id:string){
    setSelected(previous=>{const next=new Set(previous);if(next.has(id))next.delete(id);else next.add(id);return next;});
  }
  const busy=loading||acting;
  const allChecked=cards.length>0&&cards.every(item=>selected.has(item.id));

  if(loading)return <main className="flashcard-deck-page review-deck-detail"><p role="status" aria-busy="true">{uiText("正在读取卡组…")}</p></main>;
  if(!detail)return <main className="flashcard-deck-page review-deck-detail">
    <a href={backHref} className="review-back"><ArrowLeft aria-hidden="true"/>{fromCourse?uiText("返回闪卡"):uiText("返回卡组管理")}</a>
    <div role="alert" className="mt-5 rounded-xl border border-line bg-paper p-4"><p>{error||uiText("卡组不存在或已被删除。")}</p><button type="button" className={ghost} onClick={()=>setRevision(v=>v+1)}>{uiText("重新加载卡组")}</button></div>
  </main>;

  return <main className="flashcard-deck-page review-deck-detail">
    <a href={backHref} className="review-back"><ArrowLeft aria-hidden="true"/>{fromCourse?uiText("返回闪卡"):uiText("返回卡组管理")}</a>
    <div className="deck-detail-heading">
      <div className="min-w-0">
        <h1 className="break-words text-3xl font-semibold text-ink">{detail.title}</h1>
        <p className="mt-2 text-sm text-ink-soft">{detail.cardCount} {uiText("张卡片")}{detail.dueCount>0?uiText(" · {v0} 张待复习", {v0: String(detail.dueCount)}):null}{detail.newCount>0?uiText(" · {v0} 张新卡", {v0: String(detail.newCount)}):null}</p>
      </div>
      <MoreMenu label={uiText("卡组操作")}><div className="review-menu-actions">
        <button type="button" disabled={busy} onClick={()=>{setRenamingDeck(true);setConfirmDeck(false);}} className={ghost}>{uiText("重命名")}</button>
        <button type="button" disabled={busy} onClick={()=>{setConfirmDeck(true);setRenamingDeck(false);}} className={ghost}>{uiText("删除卡组")}</button>
      </div>    <section aria-label={uiText("导入导出")} className="flex flex-wrap items-center gap-2">
      <input ref={fileInput} type="file" accept=".csv,text/csv" className="sr-only" aria-label={uiText("选择 CSV 文件")}
        onChange={event=>pickFile(event.target.files?.[0])}/>
      <button type="button" disabled={busy} onClick={()=>fileInput.current?.click()} className={ghost}>{uiText("导入 CSV")}</button>
      <button type="button" disabled={busy||!detail.cardCount} onClick={()=>void runExport()} className={ghost}>{uiText("导出 CSV")}</button>

    </section>
</MoreMenu>
    </div>
    {reviewsEnabled&&(detail.dueCount>0||detail.newCount>0)?<nav aria-label={uiText("复习此卡组")} className="deck-study-actions">
      {detail.dueCount>0&&<a href={`/reviews/${workspaceId}?deck_id=${deckId}&queue=due`} className={`${button} inline-flex items-center no-underline`}>{uiText("复习到期卡（")}{detail.dueCount}）</a>}
      {detail.newCount>0&&<a href={`/reviews/${workspaceId}?deck_id=${deckId}&queue=new`} className={`${detail.dueCount>0?ghost:button} inline-flex items-center no-underline`}>{uiText("学习新卡（")}{detail.newCount}）</a>}
    </nav>:null}
    {renamingDeck?<form onSubmit={event=>{event.preventDefault();void saveRename();}} className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-paper p-3">
      <label htmlFor="deck-rename" className="sr-only">{uiText("新卡组名称")}</label>
      <input id="deck-rename" value={deckTitle} onChange={event=>setDeckTitle(event.target.value)} required maxLength={200} disabled={acting} className={`${input} min-w-0 flex-1`}/>
      <button type="submit" disabled={acting||!deckTitle.trim()||deckTitle.trim()===detail.title} className={button}>{acting?uiText("正在保存…"):uiText("保存")}</button>
      <button type="button" disabled={acting} onClick={()=>{setRenamingDeck(false);setDeckTitle(detail.title);}} className={ghost}>{uiText("取消")}</button>
    </form>:null}
    {confirmDeck?<div role="alertdialog" aria-label={uiText("确认删除卡组")} className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4">
      <p className="font-medium text-red-800">{uiText("确定删除卡组「")}{detail.title}{uiText("」吗？")}</p>
      <p className="mt-2 text-sm text-red-700">{uiText("卡组里的")}{detail.cardCount} {uiText("张闪卡会一并删除，删除后无法恢复。")}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={acting} onClick={()=>void removeDeck()} className={danger}>{acting?uiText("正在删除…"):uiText("确认删除")}</button>
        <button type="button" disabled={acting} onClick={()=>setConfirmDeck(false)} className={ghost}>{uiText("取消")}</button>
      </div>
    </div>:null}
    {notice?<p role="status" className="mt-4 break-words text-pine">{notice}</p>:null}
    {error?<div role="alert" className="mt-4 rounded-xl border border-line bg-paper p-4"><p>{uiText.error(error)}</p></div>:null}

    {importing?<div role="alertdialog" aria-label={uiText("确认导入")} className="mt-3 rounded-xl border border-line bg-paper p-4">
      <p className="font-medium">{uiText("从")}{importing.fileName} {uiText("导入")}{importing.rows.length} {uiText("张卡片？")}</p>
      {importing.errors.length?<div className="mt-2 text-sm text-ink-soft">
        <p>{importing.errors.length} {uiText("行被跳过：")}</p>
        <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-5">{importing.errors.slice(0,20).map((item,index)=><li key={index}>{item.line?uiText("第 {v0} 行：", {v0: String(item.line)}):''}{item.reason}</li>)}</ul>
      </div>:null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={acting} onClick={()=>void runImport()} className={button}>{acting?uiText("正在导入…"):uiText("确认导入")}</button>
        <button type="button" disabled={acting} onClick={()=>{setImporting(null);if(fileInput.current)fileInput.current.value='';}} className={ghost}>{uiText("取消")}</button>
      </div>
    </div>:null}

    <section aria-label={uiText("卡片列表")} className="deck-cards">
      <div className="deck-cards-heading">
        <h2>{uiText("卡片")}</h2>
      </div>
      {learner?<div className="deck-add">
        <button type="button" aria-expanded={addingCard} onClick={()=>{if(addingCard&&detail)void refresh(learner).catch(cause=>setError(message(cause)));setAddingCard(!addingCard);}}><Plus aria-hidden="true"/>{uiText("添加闪卡")}</button>
        {addingCard&&<CardCreatePanel workspaceId={workspaceId} deckId={deckId} learnerId={learner} reviewsEnabled={reviewsEnabled} onSaved={()=>void refresh(learner).catch(cause=>setError(message(cause)))}/>}
      </div>:null}
        <form role="search" hidden={!detail.cardCount&&!appliedKeyword} onSubmit={event=>{event.preventDefault();void guard(async()=>{const kw=keyword.trim();setAppliedKeyword(kw);await loadCards(learner!,kw);});}} className="deck-card-search">
          <label htmlFor="card-search" className="sr-only">{uiText("搜索卡片")}</label>
          <input id="card-search" value={keyword} onChange={event=>setKeyword(event.target.value)} maxLength={200} disabled={busy} placeholder={uiText("搜索正面或背面")} className={`${input} w-44 text-sm`}/>
          <button type="submit" disabled={busy} className={ghost}>{uiText("搜索")}</button>
          {appliedKeyword?<button type="button" disabled={busy} onClick={()=>{setKeyword('');setAppliedKeyword('');void guard(async()=>loadCards(learner!,''));}} className={ghost}>{uiText("清空")}</button>:null}
        </form>
      {selected.size?<div role="toolbar" aria-label={uiText("批量操作")} className="sticky top-2 z-10 mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-paper p-3 shadow-sm">
        <span className="text-sm">{uiText("已选")}{selected.size} {uiText("张")}</span>
        <button type="button" disabled={acting||!targets.length} onClick={()=>{setMoveOpen(true);setConfirmBatch(false);}} className={ghost}>{uiText("移动到…")}</button>
        <button type="button" disabled={acting} onClick={()=>{setConfirmBatch(true);setMoveOpen(false);}} className={danger}>{uiText("批量删除")}</button>
        <button type="button" disabled={acting} onClick={()=>setSelected(new Set())} className={ghost}>{uiText("取消选择")}</button>
      </div>:null}
      {moveOpen&&selected.size?<div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-paper p-3">
        <label htmlFor="move-target" className="text-sm">{uiText("移动到卡组：")}</label>
        <Select value={moveTarget} onValueChange={setMoveTarget}><SelectTrigger id="move-target" aria-label={uiText("移动到卡组")}><SelectValue placeholder={uiText("请选择")}/></SelectTrigger><SelectContent><SelectGroup>{targets.map(item=><SelectItem key={item.id} value={item.id}>{item.title}</SelectItem>)}</SelectGroup></SelectContent></Select>
        <button type="button" disabled={acting||!moveTarget} onClick={()=>void moveBatch()} className={button}>{acting?uiText("正在移动…"):uiText("确认移动")}</button>
        <button type="button" disabled={acting} onClick={()=>setMoveOpen(false)} className={ghost}>{uiText("取消")}</button>
      </div>:null}
      {confirmBatch?<div role="alertdialog" aria-label={uiText("确认批量删除")} className="mt-3 rounded-xl border border-red-200 bg-red-50 p-4">
        <p className="font-medium text-red-800">{uiText("确定删除选中的")}{selected.size} {uiText("张卡片吗？删除后无法恢复。")}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" disabled={acting} onClick={()=>void removeBatch()} className={danger}>{acting?uiText("正在删除…"):uiText("确认删除")}</button>
          <button type="button" disabled={acting} onClick={()=>setConfirmBatch(false)} className={ghost}>{uiText("取消")}</button>
        </div>
      </div>:null}
      {cardsError&&<div role="alert" className="v2-recovery"><p>{cardsError}</p><button type="button" disabled={cardsLoading} className={ghost} onClick={()=>void loadCards(learner!,appliedKeyword)}>{uiText("重新加载卡片")}</button></div>}
      {cardsLoading&&<p role="status">{uiText("正在读取卡片…")}</p>}
      {cards.length?<ul className="deck-card-list">
        <li className="deck-select-all"><label>
          <input type="checkbox" checked={allChecked} onChange={()=>setSelected(allChecked?new Set():new Set(cards.map(item=>item.id)))} aria-label={uiText("全选当前页")} className="size-4"/>
          <span>{uiText("全选当前页")}</span></label>
        </li>
        {cards.map(card=><li key={card.id} className="review-card-row">
          {editing?.id===card.id?<form onSubmit={event=>{event.preventDefault();void saveCard();}}>
            <label htmlFor={`front-${card.id}`} className="block text-sm font-medium">{uiText("正面")}</label>
            <textarea id={`front-${card.id}`} value={editing.front} onChange={event=>setEditing({...editing,front:event.target.value})} required rows={3} disabled={acting}
              className="mt-1 w-full rounded-xl border border-line bg-paper px-3 py-2 text-ink"/>
            <label htmlFor={`back-${card.id}`} className="mt-3 block text-sm font-medium">{uiText("背面")}</label>
            <textarea id={`back-${card.id}`} value={editing.back} onChange={event=>setEditing({...editing,back:event.target.value})} required rows={3} disabled={acting}
              className="mt-1 w-full rounded-xl border border-line bg-paper px-3 py-2 text-ink"/>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="submit" disabled={acting||!editing.front.trim()||!editing.back.trim()} className={button}>{acting?uiText("正在保存…"):uiText("保存")}</button>
              <button type="button" disabled={acting} onClick={()=>setEditing(null)} className={ghost}>{uiText("取消")}</button>
            </div>
          </form>:<div className="flex items-start gap-3">
            <input type="checkbox" checked={selected.has(card.id)} onChange={()=>toggle(card.id)} aria-label={uiText("选择卡片 {v0}", {v0: String(card.front.slice(0,20))})} className="mt-1 size-4"/>
            <div className="min-w-0 flex-1">
              <p className="break-words font-medium text-ink"><FlashcardText text={card.front}/></p>
              <p className="mt-1 break-words text-sm text-ink-soft"><FlashcardText text={card.back}/></p>
              {card.status==='draft'&&<a className="study-text-link" href={`/card-review/${card.versionId}?workspace=${workspaceId}`}>{uiText("待核对 · 核对闪卡")}</a>}
              <details className="review-record-details"><summary>{uiText("卡片详情")}</summary><p>
                {card.origin==='ai'?uiText("AI 生成"):uiText("手动添加")} {uiText("· 第")}{card.version} {uiText("版")}{card.due?uiText(" · 下次复习 {v0}", {v0: String(new Date(card.due).toLocaleDateString(uiText.locale))}):''}
              </p></details>
            </div>
            <MoreMenu label={uiText("管理卡片")}><a href={`/card-review/${card.versionId}?workspace=${workspaceId}`}>{uiText("核对与来源")}</a>
              <button type="button" disabled={busy} onClick={()=>{setEditing({id:card.id,front:card.front,back:card.back});setConfirmCard(null);}} className={ghost}>{uiText("编辑")}</button>
              <button type="button" disabled={busy} onClick={()=>{setConfirmCard(confirmCard===card.id?null:card.id);setEditing(null);}} className={ghost}>{uiText("删除")}</button>
            </MoreMenu>
          </div>}
          {confirmCard===card.id?<div role="alertdialog" aria-label={uiText("确认删除卡片")} className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3">
            <p className="text-sm font-medium text-red-800">{uiText("确定删除这张卡片吗？删除后无法恢复。")}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" disabled={acting} onClick={()=>void removeCard(card.id)} className={danger}>{acting?uiText("正在删除…"):uiText("确认删除")}</button>
              <button type="button" disabled={acting} onClick={()=>setConfirmCard(null)} className={ghost}>{uiText("取消")}</button>
            </div>
          </div>:null}
        </li>)}
      </ul>:!cardsLoading&&!cardsError?<div className="mt-4 rounded-xl border border-dashed border-line bg-paper p-6 text-center">
        <p className="text-ink-soft">{appliedKeyword?uiText("没有找到内容含「{v0}」的卡片。", {v0: String(appliedKeyword)}):uiText("这个卡组还没有卡片。")}</p>

      </div>:null}
      {nextCursor?<button type="button" disabled={loadingMore||acting} onClick={()=>{setLoadingMore(true);void loadCards(learner!,appliedKeyword,nextCursor).catch(cause=>setError(message(cause))).finally(()=>setLoadingMore(false));}}
        className="mt-4 min-h-11 text-pine underline">{loadingMore?uiText("正在读取…"):uiText("加载更多卡片")}</button>:null}
    </section>
  </main>;
}
function message(cause:unknown){
  const code=cause instanceof Error?cause.message:'';
  if(code==='learner_identity_changed')return '登录身份已变化，请返回学习记录确认后重新打开。';
  if(code==='not_found')return '卡组或卡片不存在，或当前身份没有管理权限。请重新读取。';
  if(code==='deck_title_conflict')return '已有同名卡组，请换一个名称。';
  if(code==='deck_unavailable'||code==='invalid_deck_detail')return '卡组信息暂时无法读取，请重试。';
  if(code==='cards_unavailable'||code==='invalid_card_list')return '卡片列表暂时无法读取，请重试。';
  if(code==='invalid_deck_request')return '请输入不超过200字的卡组名称，不含控制字符。';
  if(code==='invalid_card_request')return '请提供有效的卡片内容，每面不超过20000字。';
  if(code==='invalid_card_batch')return '批量操作无效：一次最多操作100张卡片。';
  if(code==='invalid_flashcard_import')return '导入内容无效：一次最多500条，每条需要正面和背面。';
  if(code==='export_too_large')return '卡组超过5000张，暂不支持导出。';
  if(code==='invalid_deck_cursor'||code==='invalid_card_cursor')return '分页标记已失效，请重新读取列表。';
  return '暂时无法完成操作，请重试。';
}
