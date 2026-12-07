'use client';
import {useUiText} from '@/i18n/text';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {ChevronDown,FileText} from 'lucide-react';
import { readPracticeSources, type PracticeSource } from './practice-sources-client';
import {originalDisplayText} from '../learning/original-display';

export function PracticeSources({ versionId,autoLoad=false }: { versionId: string;autoLoad?:boolean }) {
 return <SourceContent key={versionId} versionId={versionId} autoLoad={autoLoad}/>;
}
function SourceContent({versionId,autoLoad}:{versionId:string;autoLoad:boolean}){
 const uiText = useUiText();

  const [sources, setSources] = useState<PracticeSource[]>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const load=useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    setLoading(true); setError(false);
    try { const result = await readPracticeSources(versionId, fetch, controller.signal); if (!controller.signal.aborted) setSources(result); }
    catch { if (!controller.signal.aborted) setError(true); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  },[versionId]);
  useEffect(()=>{if(autoLoad)void load();return()=>request.current?.abort();
  },[autoLoad,load]);
  const groups=groupSources(sources??[]);
  return <section className="practice-source-list" aria-label={uiText("题目资料依据")} aria-busy={loading}>
    {loading?<p role="status" className="practice-source-status">{uiText("正在读取原文…")}</p>:null}
    {!autoLoad&&sources===undefined&&!loading&&!error?<button type="button" className="study-text-link" onClick={()=>void load()}>{uiText("查看原文摘录")}</button>:null}
    {error ? <div className="practice-source-status" role="alert"><p>{uiText("原文暂时无法加载。")}</p><button type="button" className="study-text-link" onClick={()=>void load()}>{uiText("重新加载")}</button></div> : null}
    {sources?.length === 0 ? <p role="status" className="practice-source-status">{uiText("这道题暂未关联原文，来源仍需核对。")}</p> : null}
    {groups.length ? <ul>{groups.map(({source,key}) => <li key={key} className="practice-source-item">
      <div className="practice-source-meta"><span>{source.source_time_range_ms?uiText("音频 {v0}", {v0: String(source.source_time_range_ms.map(ms=>`${Math.floor(ms/60000)}:${String(Math.floor(ms/1000)%60).padStart(2,'0')}`).join('–'))}):source.page_number?uiText("第 {v0} 页", {v0: String(source.page_number)}):uiText("原文摘录")}</span></div>
      <blockquote>{originalDisplayText(source.source_quote)}</blockquote>
      <a className="practice-source-link" href={`/source-review/${source.document_version_id}?block=${source.block_id}`} target="_blank" rel="noopener noreferrer" aria-label={uiText("查看{v0}完整原文（新窗口）", {v0: source.page_number?uiText('第 {v0} 页',{v0:source.page_number}):''})}>{uiText("查看完整原文")}<span aria-hidden="true">↗</span></a>
    </li>)}</ul> : null}
  </section>;
}

function groupSources(sources:PracticeSource[]){
 const groups=new Map<string,{key:string;source:PracticeSource}>();
 for(const source of sources){
  const key=JSON.stringify([source.document_version_id,source.page_id,source.block_id,source.source_quote,source.bbox,source.source_time_range_ms]);
  if(!groups.has(key))groups.set(key,{key,source});
 }
 return [...groups.values()];
}

export function SourceDisclosure({versionId,openRequest=0,label='查看原文'}:{versionId:string;openRequest?:number;label?:React.ReactNode}){
 const uiText=useUiText();
 const [open,setOpen]=useState(false),details=useRef<HTMLDetailsElement>(null);
 useEffect(()=>{if(openRequest>0&&details.current){details.current.open=true;setOpen(true);details.current.querySelector('summary')?.focus();details.current.scrollIntoView?.({block:'nearest'});}},[openRequest]);
 return <details ref={details} className="practice-source-disclosure" onToggle={e=>setOpen(e.currentTarget.open)}><summary><span className="practice-source-title"><FileText aria-hidden="true"/>{typeof label==='string'?uiText(label):label}</span><ChevronDown className="practice-source-chevron" aria-hidden="true"/></summary><div className="practice-source-body">{open&&<PracticeSources key={versionId} versionId={versionId} autoLoad/>}</div></details>;
}
