"use client";
import {useUiText} from '@/i18n/text';
import {LocalizedLoading} from '@/i18n/loading-text';


import React from "react";
import {ReadingControls,ReadingNavigation} from '../courses/reading-navigation';
import {OcrReviewPanel} from "./enhanced-ocr/review-panel";
import Link from "next/link";
import Image from "next/image";
import {sourcePreviewKind} from "./source-preview-kind";
import dynamic from "next/dynamic";
import {AudioSourcePreview} from './audio-source-preview';
import {originalDisplayText} from '../learning/original-display';
import {AssistantMessage} from '../courses/assistant-message';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {collectSourcePages} from "./source-review-pagination";
import { resolveSourceReviewTarget } from './source-review-target';
import {
  createSourceReviewClient,
  SourceReviewApiError,
  type SourceReviewBlock,
  type SourceReviewLocation,
  type SourceReviewPage,
} from "./source-review-client";

const client = createSourceReviewClient();
const LOW_CONFIDENCE_THRESHOLD = 0.8;
const PdfSourcePreview = dynamic(() => import("./pdf-source-preview").then(module => module.PdfSourcePreview), {
  ssr: false,
  loading: () => <LocalizedLoading className="p-4 text-sm text-ink-soft" text="正在加载原文查看器…"/>,
});

export function SourceReviewPanel({ documentVersionId, initialBlockId,embedded=false }: { documentVersionId: string; initialBlockId?: string;embedded?:boolean }) {
 const uiText = useUiText();

  const [pages, setPages] = useState<SourceReviewPage[]>([]);
  const [pagesRevision, setPagesRevision] = useState(0);
  const [selectedPageId, setSelectedPageId] = useState<string>();
  const [blocks, setBlocks] = useState<SourceReviewBlock[]>([]);
  const [selectedSource, setSelectedSource] = useState<SourceReviewLocation>();
  const [pagesLoading, setPagesLoading] = useState(true);
  const [blocksLoading, setBlocksLoading] = useState(false);
  const [blocksFailed, setBlocksFailed] = useState(false);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [pendingBlockId, setPendingBlockId] = useState<string>();
  const [mobilePreviewOpen, setMobilePreviewOpen] = useState(false);
  const [showLowConfidence, setShowLowConfidence] = useState(false);
  const [error, setError] = useState("");
  const pageRequest = useRef(0);
  const blockRequest = useRef(0);
  const sourceRequest = useRef(0);
  const pageController = useRef<AbortController | null>(null);
  const blockController = useRef<AbortController | null>(null);
  const sourceController = useRef<AbortController | null>(null);
  const invalidateRequests = useCallback(() => {
    ++pageRequest.current; ++blockRequest.current; ++sourceRequest.current;
    pageController.current?.abort(); blockController.current?.abort(); sourceController.current?.abort();
  }, []);
  const invalidateBlocks = useCallback(() => { ++blockRequest.current; blockController.current?.abort(); }, []);

  const loadPages = useCallback(async () => {
    const request = ++pageRequest.current;
    ++blockRequest.current;
    ++sourceRequest.current;
    pageController.current?.abort(); blockController.current?.abort(); sourceController.current?.abort();
    const controller = new AbortController(); pageController.current = controller;
    setSelectedSource(undefined);
    setMobilePreviewOpen(false);
    setSourceLoading(false);
    setPendingBlockId(undefined);
    setBlocks([]);
    setBlocksLoading(false);
    setBlocksFailed(false);
    setPagesLoading(true);
    setError("");
    try {
      const [result, target] = await Promise.all([
        collectSourcePages(cursor => client.listPages(documentVersionId, controller.signal, cursor), controller.signal),
        initialBlockId ? resolveSourceReviewTarget({ documentVersionId, blockId: initialBlockId, getBlockSource: id => client.getBlockSource(id, controller.signal) }) : Promise.resolve(undefined),
      ]);
      if (request !== pageRequest.current) return;
      const items = target && !result.some(page => page.id === target.page.id) ? [...result, target.page].sort((a, b) => a.pageNumber - b.pageNumber) : result;
      setPages(items);
      setPagesRevision(revision => revision + 1);
      setSelectedPageId((current) => target?.page.id ?? (current && items.some((page) => page.id === current) ? current : items[0]?.id));
      if (target) setSelectedSource(target);
    } catch (caught) {
      if (request !== pageRequest.current) return;
      setError(messageFor(caught));
      setPages([]);
      setSelectedPageId(undefined);
    } finally {
      controller.abort();
      if (request === pageRequest.current) setPagesLoading(false);
    }
  }, [documentVersionId, initialBlockId]);

  const loadBlocks = useCallback(async (pageId: string) => {
    const request = ++blockRequest.current;
    blockController.current?.abort();
    const controller = new AbortController(); blockController.current = controller;
    setBlocksLoading(true);
    setBlocksFailed(false);
    setError("");
    try {
      const result = await collectSourcePages(cursor => client.listBlocks(pageId, {}, controller.signal, cursor), controller.signal);
      if (request !== blockRequest.current) return;
      setBlocks(result);
    } catch (caught) {
      if (request !== blockRequest.current) return;
      setBlocksFailed(true);
      setError(messageFor(caught));
      setBlocks([]);
    } finally {
      controller.abort();
      if (request === blockRequest.current) setBlocksLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPages();
    return invalidateRequests;
  }, [loadPages, invalidateRequests]);

  useEffect(() => {
    if (!selectedPageId) {
      setBlocks([]);
      return;
    }
    setSelectedSource(current => current?.page.id === selectedPageId ? current : undefined);
    void loadBlocks(selectedPageId);
    return invalidateBlocks;
  }, [loadBlocks, selectedPageId, pagesRevision, invalidateBlocks]);

  const selectedPage = pages.find((page) => page.id === selectedPageId);
  const visibleBlocks = useMemo(
    () => showLowConfidence ? blocks.filter((block) => block.confidence < LOW_CONFIDENCE_THRESHOLD) : blocks,
    [blocks, showLowConfidence],
  );
  const reviewCount = blocks.filter(block => block.confidence < LOW_CONFIDENCE_THRESHOLD).length;

  function selectPage(pageId: string) {
    if (pageId === selectedPageId) return;
    ++blockRequest.current;
    ++sourceRequest.current;
    blockController.current?.abort(); sourceController.current?.abort();
    setSelectedSource(undefined);
    setMobilePreviewOpen(false);
    setSourceLoading(false);
    setPendingBlockId(undefined);
    setBlocks([]);
    setBlocksLoading(true);
    setBlocksFailed(false);
    setSelectedPageId(pageId);
  }

  async function selectBlock(block: SourceReviewBlock) {
    if (selectedSource?.block.id === block.id) { setMobilePreviewOpen(true); return; }
    const request = ++sourceRequest.current;
    sourceController.current?.abort();
    const controller = new AbortController(); sourceController.current = controller;
    setSelectedSource(undefined);
    setSourceLoading(true);
    setPendingBlockId(block.id);
    setError("");
    try {
      const source = await resolveSourceReviewTarget({ documentVersionId, blockId: block.id, getBlockSource: id => client.getBlockSource(id, controller.signal) });
      if (request !== sourceRequest.current) return;
      if (source.page.id !== block.pageId) throw new Error("source_target_mismatch");
      setSelectedSource(source);
      setMobilePreviewOpen(true);
    } catch (caught) {
      if (request !== sourceRequest.current) return;
      setSelectedSource(undefined);
      setError(messageFor(caught));
    } finally {
      controller.abort();
      if (request === sourceRequest.current) { setSourceLoading(false); setPendingBlockId(undefined); }
    }
  }

  return (
    <div className={embedded?"w-full":"mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 sm:py-10"}>
      {!embedded&&<header className="max-w-3xl">
        <span className="inline-flex rounded-full bg-pine-soft px-3 py-1 text-xs font-medium text-pine">{uiText("人工复核")}</span>
        <h1 className="mt-4 font-display text-3xl font-bold sm:text-4xl">{uiText("原文核对")}</h1>
        <p className="mt-3 leading-relaxed text-ink-soft">{uiText("选择一段内容，查看对应原文。")}</p>
        <Link href="/workspaces" className="mt-4 inline-flex min-h-10 items-center text-sm font-medium text-pine hover:underline">{uiText("← 返回学习记录")}</Link>
      </header>}

      {error && (
        <div role="alert" className="mt-6 flex flex-col gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 sm:flex-row sm:items-center sm:justify-between">
          <span>{uiText.error(error)}</span>
          <button type="button" onClick={() => void loadPages()} className="min-h-10 shrink-0 rounded-lg border border-red-300 px-3 py-2 font-medium hover:bg-red-100">{uiText("重新读取")}</button>
        </div>
      )}

      <section className={`grid gap-5 ${embedded?'source-reading-layout':''} ${embedded?'':'mt-7'} ${!embedded||selectedSource||sourceLoading?'lg:grid-cols-[minmax(0,1fr)_minmax(360px,0.85fr)]':''}`} aria-label={uiText("来源核对工作区")}>
        {(!embedded||selectedSource||sourceLoading)&&<div className="hidden lg:block"><SourcePreview location={selectedSource} loading={sourceLoading} /></div>}

        <section className={embedded?"source-reading min-w-0":"min-w-0 overflow-hidden rounded-2xl border border-line bg-card shadow-card"} aria-busy={pagesLoading || blocksLoading}>
          {(!embedded||pagesLoading||pages.length!==1||blocksFailed)&&<div className={embedded?"source-reading-pages":"px-5 pt-5 sm:px-6 sm:pt-6"}>
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
              <div>
                {!embedded&&<h2 className="font-display text-lg font-semibold text-ink">{uiText("识别内容")}</h2>}
                {(!embedded||pagesLoading||!selectedPage||blocksFailed)&&<p className="mt-1 text-sm text-ink-soft">
                  {pagesLoading ? uiText("正在读取资料页面…") : selectedPage ? uiText("第 {v0} 页{v1}", {v0: String(selectedPage.pageNumber),v1: String(blocksLoading ? uiText(" · 正在读取…") : blocksFailed ? uiText(" · 内容尚未读出") : "")}) : uiText("没有可核对的资料页面")}
                </p>}
              </div>
            </div>

            {!pagesLoading && pages.length > 1 && (embedded?<ReadingControls><ReadingNavigation label={uiText("资料页")} items={pages.map(page=>({id:page.id,title:`第 ${page.pageNumber} 页`}))} selected={selectedPageId??''} onSelect={selectPage} busy={blocksLoading}/></ReadingControls>:<nav className="mt-4 flex gap-2 overflow-x-auto pb-1" aria-label={uiText("选择资料页")}>
                {pages.map((page) => (
                  <button
                    key={page.id}
                    type="button"
                    aria-current={page.id === selectedPageId ? "page" : undefined}
                    onClick={() => selectPage(page.id)}
                    className={`min-h-9 shrink-0 rounded-lg px-3 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pine/40 ${page.id === selectedPageId ? "bg-pine-soft text-pine" : "text-ink-soft hover:bg-paper hover:text-ink"}`}
                  >
                    {uiText("第")}{page.pageNumber} {uiText("页")}</button>
                ))}
              </nav>
            )}

          </div>}

          <OcrReviewPanel reading={embedded} key={`${documentVersionId}:${selectedPage?.pageNumber??'none'}`} documentVersionId={selectedPage?documentVersionId:undefined} pageNumber={selectedPage?.pageNumber} onPreview={embedded?undefined:selectedSource?()=>setMobilePreviewOpen(true):blocks[0]?()=>void selectBlock(blocks[0]):undefined}>
          <div className={embedded?"source-reading-body":"max-h-[42rem] overflow-y-auto px-5 pb-5 pt-5 sm:px-6 sm:pb-6"}>
            {(reviewCount>0||showLowConfidence)&&<label className="mb-4 inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg bg-paper px-3 text-sm text-ink-soft transition hover:text-ink">
              <input type="checkbox" checked={showLowConfidence} onChange={event=>setShowLowConfidence(event.target.checked)} className="h-4 w-4 rounded border-line-strong text-pine focus:ring-pine"/>
              {uiText("只看可能有误的内容")}{reviewCount>0?`（${reviewCount}）`:''}
            </label>}
            <div className={embedded?"source-reading-surface":""}>
            {pagesLoading || blocksLoading ? (
              <div className="grid gap-3" aria-label={uiText("正在读取内容")}>
                {[0, 1, 2].map((item) => <div key={item} className="h-24 rounded-xl border border-line bg-paper motion-safe:animate-pulse" />)}
              </div>
            ) : blocksFailed ? (
              <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-10 text-center text-sm text-red-800">{uiText("内容未能加载，请重试。")}</p>
            ) : visibleBlocks.length === 0 ? (
              <p className="rounded-xl border-2 border-dashed border-line-strong px-4 py-10 text-center text-sm text-ink-soft">
                {showLowConfidence ? uiText("这一页没有标记为可能有误的内容。") : uiText("这一页没有可展示的识别内容。")}
              </p>
            ) : (
              <ol className={embedded?'grid gap-3':'grid gap-2'} aria-label={uiText("资料内容列表")}>
                {visibleBlocks.map((block) => <BlockButton key={block.id} showSourceAction={!embedded} embedded={embedded} block={block} selected={selectedSource?.block.id === block.id} loading={pendingBlockId===block.id} onSelect={selectBlock} />)}
              </ol>
            )}
            </div>
          </div>
          </OcrReviewPanel>
        </section>
      </section>
      <MobileSourceDrawer open={mobilePreviewOpen} location={selectedSource} onClose={() => setMobilePreviewOpen(false)} />
    </div>
  );
}

export function MobileSourceDrawer({ open, location, onClose }: { open: boolean; location?: SourceReviewLocation; onClose(): void }) {
  if (!open || !location) return null;
  return <OpenMobileSourceDrawer location={location} onClose={onClose} />;
}

function OpenMobileSourceDrawer({ location, onClose }: { location: SourceReviewLocation; onClose(): void }) {
 const uiText = useUiText();

  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const mobile = window.matchMedia("(max-width: 1023px)");
    const checkViewport = () => { if (!mobile.matches) close.current(); };
    if (mobile.matches) element.showModal();
    else close.current();
    mobile.addEventListener("change", checkViewport);
    return () => {
      mobile.removeEventListener("change", checkViewport);
      element.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  function keepFocusInside(event: React.KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== "Tab") return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex="0"]'))
      .filter(element => element.getClientRects().length > 0);
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (!first || !last) { event.preventDefault(); return; }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault(); first.focus();
    }
  }
  const previewUrl = location.originalAvailable===false?'':sourceUrlForPage(location.sourceUrl, location.page.pageNumber);
  return (
    <dialog ref={dialog} onKeyDown={keepFocusInside} onCancel={event => { event.preventDefault(); onClose(); }} id="source-preview-drawer" role="dialog" aria-modal="true" aria-label={uiText("原文第 {v0} 页预览", {v0: String(location.page.pageNumber)})} className="fixed inset-0 z-50 m-0 flex h-dvh max-h-none w-screen max-w-none flex-col border-0 bg-paper p-0 text-ink lg:hidden">
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div>
          <p className="text-xs font-medium text-pine">{uiText("原文对照")}</p>
          <h2 className="font-display text-lg font-bold">{uiText("第")}{location.page.pageNumber} {uiText("页原文")}</h2>
        </div>
        <button type="button" onClick={onClose} className="min-h-10 rounded-lg border border-line-strong px-3 text-sm font-medium text-ink-soft hover:border-pine hover:text-pine">{uiText("关闭")}</button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">{location.originalAvailable!==false&&location.block.sourceTimeRangeMs&&sourcePreviewKind({sourceMimeType:location.sourceMimeType,sourceTimeRangeMs:location.block.sourceTimeRangeMs})==='audio'?<AudioSourcePreview key={location.block.id} sourceUrl={location.sourceUrl} range={location.block.sourceTimeRangeMs} quote={location.sourceQuote}/>:<SourceFilePreview location={location}/>}</div>
      <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-3">

        <a hidden={!previewUrl} href={previewUrl||undefined} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center rounded-lg bg-pine px-3 text-sm font-medium text-white hover:bg-pine-deep">{previewUrl?uiText("打开原件"):null}</a>
      </div>
    </dialog>
  );
}

function SourcePreview({ location, loading }: { location?: SourceReviewLocation; loading: boolean }) {
 const uiText = useUiText();

  if (loading) {
    return <section className="min-h-[30rem] rounded-2xl border border-line bg-card p-5 shadow-card" aria-busy="true" aria-label={uiText("正在定位原文")}><p className="text-sm text-ink-soft">{uiText("正在定位原文…")}</p></section>;
  }
  if (!location) {
    return (
      <section className="flex min-h-[30rem] flex-col justify-center rounded-2xl border border-dashed border-line-strong bg-paper px-7 py-10 text-center" aria-label={uiText("原文预览")}>
        <h2 className="font-display text-xl font-bold">{uiText("原文预览")}</h2>
        <p className="mx-auto mt-3 max-w-sm text-sm leading-relaxed text-ink-soft">{uiText("点击内容下方的“查看原文件”，核对对应位置。")}</p>
      </section>
    );
  }
  if(location.originalAvailable!==false&&location.block.sourceTimeRangeMs&&sourcePreviewKind({sourceMimeType:location.sourceMimeType,sourceTimeRangeMs:location.block.sourceTimeRangeMs})==='audio')return <AudioSourcePreview key={location.block.id} sourceUrl={location.sourceUrl} range={location.block.sourceTimeRangeMs} quote={location.sourceQuote}/>;
  const previewUrl = location.originalAvailable===false?'':sourceUrlForPage(location.sourceUrl, location.page.pageNumber);
  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-card shadow-card" aria-label={uiText("原文预览")}>
      <div className="border-b border-line px-5 py-4">
        <p className="text-xs font-medium text-pine">{uiText("原文对照")}</p>
        <h2 className="mt-1 font-display text-xl font-bold">{uiText("第")}{location.page.pageNumber} {uiText("页")}</h2>
      </div>
      <div className="max-h-[36rem] overflow-auto"><SourceFilePreview location={location}/></div>
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">

        <a hidden={!previewUrl} href={previewUrl||undefined} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center rounded-lg bg-pine px-3 text-sm font-medium text-white hover:bg-pine-deep">{previewUrl?uiText("打开原件"):null}</a>
      </div>
    </section>
  );
}

export function SourceFilePreview({location}:{location:SourceReviewLocation}){
 const uiText = useUiText();

 const wholePage=location.block.bbox.every((value,index)=>value===[0,0,1,1][index]);
 if(location.previewImageUrl)return <div><p className="p-3 text-sm text-ink-soft">{wholePage?uiText("整图来源 · 请结合完整来源图核对，尚未定位到具体文字区域。"):uiText("来源图 · 请核对 AI 识别的文字、标注和关系。")}</p><Image unoptimized src={location.previewImageUrl} alt={uiText("第 {v0} 页来源图", {v0: String(location.page.pageNumber)})} width={1200} height={900} className="h-auto w-full object-contain"/></div>;
 if(location.originalAvailable===false){const time=(ms:number)=>`${Math.floor(ms/60000)}:${String(Math.floor(ms/1000)%60).padStart(2,'0')}`;return <div className="p-5"><p className="text-sm text-ink-soft">{uiText("原文件保留期已结束，题目与来源摘录已保留。")}</p>{location.block.sourceTimeRangeMs&&<p className="mt-2 text-sm">{uiText("原视频或录音")}{location.block.sourceTimeRangeMs.map(time).join('–')}</p>}<blockquote className="mt-4 whitespace-pre-wrap break-words">{originalDisplayText(location.sourceQuote)}</blockquote></div>;}


 const kind=sourcePreviewKind({sourceMimeType:location.sourceMimeType,sourceTimeRangeMs:location.block.sourceTimeRangeMs});
 if(kind==='image')return <Image unoptimized src={location.sourceUrl} alt={uiText("第 {v0} 页原始图片", {v0: String(location.page.pageNumber)})} width={1200} height={900} className="h-auto w-full object-contain"/>;
 if(kind==='text')return <div className="p-5"><p className="text-sm text-ink-soft">{uiText("已定位到引用段落；查看完整资料及排版，请打开原件。")}</p><blockquote className="mt-4 whitespace-pre-wrap break-words">{originalDisplayText(location.sourceQuote)}</blockquote></div>;
 return <div><p className="p-3 text-sm text-ink-soft">{wholePage?uiText("已定位到整页，暂无精确文字区域。"):uiText("已定位到引用所在区域，可查看完整页面与上下文。")}</p><PdfSourcePreview sourceUrl={location.sourceUrl} pageNumber={location.page.pageNumber} bbox={location.block.bbox}/></div>;
}

function BlockButton({ block, selected, loading, onSelect,embedded=false,showSourceAction=true }: { showSourceAction?:boolean;embedded?:boolean;block: SourceReviewBlock; selected: boolean; loading: boolean; onSelect(block: SourceReviewBlock): void }) {
 const uiText = useUiText();

  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { if(selected) button.current?.scrollIntoView?.({block:"nearest",inline:"nearest"}); },[selected]);
  const text = originalDisplayText(block.text ?? block.markdown ?? "未识别文字内容");
  return (
    <li className={embedded?"source-reading-block min-w-0":undefined} style={{ contentVisibility: "auto" }}>
      <div className={embedded?`${selected?'bg-pine-soft/30':''}`:`rounded-xl border px-4 py-4 sm:px-5 ${selected ? "border-pine/40 bg-pine-soft/40" : "border-line bg-card"}`}>
        {block.confidence < LOW_CONFIDENCE_THRESHOLD && <p className="mb-2 text-xs font-medium text-warn">{uiText("识别内容可能有误")}</p>}
        <div className="[overflow-wrap:anywhere] text-[15px] leading-7 text-ink">{embedded||block.markdown&&['formula','table','list','list_item','heading'].includes(block.blockType)?<AssistantMessage text={originalDisplayText(block.markdown??block.text??'')}/>:<span className="whitespace-pre-wrap">{text}</span>}</div>
        {showSourceAction&&<button type="button" ref={button} disabled={loading} onClick={() => onSelect(block)} className="mt-3 inline-flex min-h-9 items-center rounded-md text-sm font-medium text-pine hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pine/30 disabled:opacity-60">
          {loading?uiText("正在打开…"):block.sourceTimeRangeMs?uiText("回听原音"):uiText("查看原文件")} <span aria-hidden="true" className="ml-1">↗</span>
        </button>}
      </div>
    </li>
  );
}

function messageFor(caught: unknown) {
  return caught instanceof SourceReviewApiError ? caught.message : "来源读取失败，请稍后重试";
}

export function sourceUrlForPage(sourceUrl: string, pageNumber: number): string {
  const url = new URL(sourceUrl);
  url.hash = `page=${pageNumber}`;
  return url.toString();
}
