'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import {AiActivity} from '@/components/ui/ai-activity';
import React,{useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {AssistantMessage} from '@/features/courses/assistant-message';
type Review={enabled:boolean;canEnhance:boolean;state:string;markdown?:string;errorCode?:string;enhancementError?:string;riskReason?:string};
const messages:Record<string,string>={enhanced_ocr_budget_exceeded:'已达到增强识别费用或页数上限。',parse_budget_exceeded:'已达到资料解析额度。',enhanced_ocr_page_limit:'已达到单份资料识别页数上限。',enhanced_ocr_disabled:'增强识别暂未开启。',enhanced_ocr_submission_unknown:'上次提交结果待核实，已暂停重复调用。',enhanced_ocr_provider_failed:'识别服务未完成本页处理，结果待核实。'};
const waiting=new Set(['queued','running','submitted','submitting','cancel_requested']);
export function OcrReviewPanel({documentVersionId,pageNumber,onPreview,children,reading=false}:{documentVersionId?:string;pageNumber?:number;onPreview?:()=>void;children?:React.ReactNode;reading?:boolean}){
 const uiText = useUiText();

 const [data,setData]=useState<Review>(),[error,setError]=useState(''),[busy,setBusy]=useState(false),[enhanced,setEnhanced]=useState(true),[refresh,setRefresh]=useState(0);
 const active=useRef(false),scope=useRef('');const path=documentVersionId&&pageNumber?`/api/v1/document-versions/${encodeURIComponent(documentVersionId)}/pages/${pageNumber}/enhance`:'';scope.current=path;
 useEffect(()=>{const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;setData(undefined);setError('');setBusy(false);if(!path)return()=>controller.abort();
  async function read(){try{const r=await fetch(path,{signal:controller.signal,cache:'no-store'});const body=await r.json();if(!r.ok)throw Error(body.error?.message??'增强识别状态读取失败。');if(controller.signal.aborted)return;setData(body.data);if(waiting.has(body.data.state))timer=setTimeout(()=>void read(),3000);}catch(e){if(!controller.signal.aborted)setError((e as Error).message);}}
  void read();return()=>{controller.abort();clearTimeout(timer);};
 },[path,refresh]);
 async function enhance(){if(active.current)return;active.current=true;setBusy(true);setError('');const started=path;
  try{const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:'{}',signal:AbortSignal.timeout(15000)});const body=await r.json();if(!r.ok)throw Error(body.error?.message??'增强识别未能启动。');if(scope.current!==started)return;setData(body.data);setEnhanced(true);setRefresh(n=>n+1);}catch(e){if(scope.current===started)setError((e as Error).message);}finally{active.current=false;if(scope.current===started)setBusy(false);}
 }
 const isWaiting=!!data&&waiting.has(data.state),reason=data?.enhancementError??data?.errorCode;
 const showEnhanced=enhanced&&data?.state==='settled'&&!!data.markdown;
 const canRequest=!!data?.enabled&&!!data.canEnhance&&data.state!=='settled';
 return <section aria-label={uiText("识别结果")}>
  {showEnhanced?<div className={reading?"source-reading-enhanced":"px-5 pb-5 pt-5 sm:px-6 sm:pb-6"}><div className={reading?"source-reading-surface":"rounded-xl border border-line bg-card px-4 py-4 sm:px-5"}><p className="mb-3 text-xs font-medium text-ink-soft">{uiText("增强识别结果")}</p><div className="break-words text-[15px] leading-7 text-ink"><AssistantMessage text={data.markdown!}/></div>{onPreview&&<Button variant="ghost" size="sm" className="mt-3 min-h-9 px-0 text-pine" onClick={onPreview}>{uiText("查看本页原文")}</Button>}</div><p className="mt-3 text-xs leading-relaxed text-ink-soft">{uiText("增强结果供核对，不会修改已有题目和来源。")}</p></div>:children}
  {(data?.state==='settled'&&!!data.markdown||canRequest||isWaiting||reason||error)&&<div className={reading?"source-reading-ocr-actions":"mx-5 border-t border-line py-4 sm:mx-6"}>
   <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
    {!isWaiting&&<p className="text-sm text-ink-soft">{data?.state==='settled'&&data.markdown?uiText("切换查看不同识别结果"):canRequest?uiText("文字或公式有遗漏？"):''}</p>}
    {isWaiting&&<AiActivity label={uiText("正在重新识别本页")} detail="当前内容仍可查看。"/>}
    {data?.state==='settled'&&data.markdown?<Button variant="outline" size="sm" className="min-h-9" onClick={()=>setEnhanced(value=>!value)}>{enhanced?uiText("查看原识别"):uiText("查看增强结果")}</Button>:canRequest&&!isWaiting?<Button variant="outline" size="sm" className="min-h-9" disabled={busy} onClick={()=>void enhance()}>{busy?uiText("正在提交…"):uiText("增强本页识别")}</Button>:null}
   </div>
   {reason&&<p role="status" className="mt-2 text-sm text-ink-soft">{messages[reason]?uiText(messages[reason]):(data?.state==='failed'||data?.state==='dead_lettered'?uiText("增强识别未完成，原识别结果已保留。"):undefined)}</p>}
   {error&&<p role="alert" className="mt-2 text-sm text-red-700">{uiText.error(error)}<button type="button" className="ml-2 underline" onClick={()=>setRefresh(n=>n+1)}>{uiText("刷新")}</button></p>}
  </div>}
 </section>;
}
