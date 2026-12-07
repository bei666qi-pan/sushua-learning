'use client';
import {useUiText} from '@/i18n/text';
import {LocalizedLoading} from '@/i18n/loading-text';

import React,{useEffect,useState} from 'react';
import dynamic from 'next/dynamic';
import {createSourceReviewClient,type SourceReviewPage,type SourceReviewBlock,type SourceReviewLocation} from '../documents/source-review-client';
import {originalDisplayText} from './original-display';
const OriginalPreview=dynamic(()=>import('../documents/source-review-panel').then(m=>m.SourceFilePreview),{loading:()=> <LocalizedLoading text="正在加载原始页面…"/>});
const client=createSourceReviewClient();
export function DocumentReader({documentVersionId}:{documentVersionId:string}){
 const uiText = useUiText();

 const [pages,setPages]=useState<SourceReviewPage[]>([]),[page,setPage]=useState(0),[blocks,setBlocks]=useState<SourceReviewBlock[]>([]),[source,setSource]=useState<SourceReviewLocation>(),[busy,setBusy]=useState(true),[error,setError]=useState(''),[revision,setRevision]=useState(0),[original,setOriginal]=useState(false);
 useEffect(()=>{const c=new AbortController();setBusy(true);setError('');void(async()=>{try{let cursor:string|undefined;const all:SourceReviewPage[]=[];do{const r=await client.listPages(documentVersionId,c.signal,cursor);all.push(...r.items);cursor=r.nextCursor;}while(cursor);if(c.signal.aborted)return;setPages(all);if(!all.length)setBusy(false);try{const saved=Number(sessionStorage.getItem(`sushua:reading:${documentVersionId}`));if(Number.isInteger(saved)&&saved>=0&&saved<all.length)setPage(saved);}catch{}}catch(e){if(!c.signal.aborted){setError(e instanceof Error?e.message:'资料未能读取');setBusy(false);}}})();return()=>c.abort();},[documentVersionId,revision]);
 const pageId=pages[page]?.id;
 useEffect(()=>{if(!pageId)return;const c=new AbortController();setBusy(true);setError('');setBlocks([]);setSource(undefined);
  void(async()=>{try{let cursor:string|undefined;const all:SourceReviewBlock[]=[];do{const r=await client.listBlocks(pageId,{},c.signal,cursor);all.push(...r.items);cursor=r.nextCursor;}while(cursor);if(c.signal.aborted)return;setBlocks(all);if(all[0])setSource(await client.getBlockSource(all[0].id,c.signal));try{sessionStorage.setItem(`sushua:reading:${documentVersionId}`,String(page));}catch{}}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'本页未能读取');}finally{if(!c.signal.aborted)setBusy(false);}})();return()=>c.abort();
 },[pageId,documentVersionId,page,revision]);
 return <section className="document-reader" aria-label={uiText("原资料阅读")}>{pages.length>1&&<header><label>{uiText("目录")}<select aria-label={uiText("选择资料页")} value={page} onChange={e=>setPage(Number(e.target.value))}>{pages.map((p,i)=><option key={p.id} value={i}>{uiText("第")}{p.pageNumber} {uiText("页")}</option>)}</select></label><span>{uiText("第")}{pages[page]?.pageNumber??'—'} / {pages.length||'—'} {uiText("页")}</span><div><button className="study-outline-button" aria-label={uiText("上一页")} disabled={page===0||busy} onClick={()=>setPage(p=>p-1)}>{uiText("上一页")}</button><button className="study-outline-button" aria-label={uiText("下一页")} disabled={page>=pages.length-1||busy} onClick={()=>setPage(p=>p+1)}>{uiText("下一页")}</button></div></header>}
  {error&&<p className="upload-inline-error" role="alert">{uiText.error(error)}<button className="study-text-link" onClick={()=>setRevision(n=>n+1)}>{uiText("重新读取")}</button></p>}
  <article aria-busy={busy}>{busy?<p role="status">{uiText("正在读取这一页…")}</p>:blocks.length?<>{blocks.map(b=>b.blockType==='heading'?<h2 key={b.id}>{originalDisplayText(b.text??b.markdown??'')}</h2>:<p key={b.id}>{originalDisplayText(b.text??b.markdown??'')}</p>)}</>:!error?<p>{uiText("这一页没有识别出文字，可查看原始页面。")}</p>:null}</article>
  {source&&<details open={original} onToggle={e=>setOriginal(e.currentTarget.open)} className="document-original"><summary>{uiText("查看原始页面")}</summary>{original&&<OriginalPreview location={source}/>}<a href={source.sourceUrl} target="_blank" rel="noreferrer" className="study-text-link">{uiText("打开原件")}</a></details>}
 </section>;
}
