'use client';
import {useUiText} from '@/i18n/text';

import {LoadingState} from '@/components/ui/loading-state';
import React,{useEffect,useRef,useState} from 'react';
import {TeacherFace} from './teacher-face';
import {QueueNotice} from '@/components/study/queue-notice';
import {AiDegradedState,aiFallbackKind} from '@/components/study/ai-degraded-state';
import {v7 as uuidv7} from 'uuid';
import {TutorCard,TutorLoading,HintContent,SectionLabel,lessonLines} from './presentation';
import {AiReplyRating} from '@/features/engagement/ai-reply-rating';
import {normalizeAnswerDoubt,HINTS,type TutorHint,type TutorLesson,type TutorDrill,type TutorMode,type TutorSource} from './contracts';
export type TutorItem={requestKey?:string;id:string;mode:TutorMode;state:string;error?:string|null;output?:TutorHint|TutorLesson|Partial<TutorDrill>|null;sources?:TutorSource[];selectedAnswer?:string|null;correct?:boolean|null;retryRequest?:{mode:TutorMode;parentId?:string;stepId?:string;causeCode?:string};progress?:{label:string;stage?:string}|null};
export type TutorAction={mode:TutorMode;parentId?:string;stepId?:string;causeCode?:string};
export type TutorAdapter={key:string;read():Promise<TutorItem[]>;generate(action:TutorAction,key:string):Promise<void>;answer(id:string,answer:string):Promise<void>};
const button='min-h-11 rounded-lg border border-line px-3 py-2 text-sm text-pine disabled:opacity-50 hover:bg-pine-soft';
export function UnifiedTutorPanel({adapter,answered,pending,onHintCount,userChoice,startOnOpen=false,onViewSource}:{adapter:TutorAdapter;answered:boolean;pending:boolean;onHintCount(count:number):void;userChoice?:string[];startOnOpen?:boolean;onViewSource?:()=>void}){
 const uiText = useUiText();

 const initialRead=useRef(true);
 const answeredRef=useRef(answered);answeredRef.current=answered;
 const current=useRef(adapter);current.current=adapter;const hintCallback=useRef(onHintCount);hintCallback.current=onHintCount;
 const [items,setItems]=useState<TutorItem[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),[ready,setReady]=useState(false),[open,setOpen]=useState(false),[level,setLevel]=useState(0),[selected,setSelected]=useState<Record<string,string>>({});
 const [errorCode,setErrorCode]=useState<string|undefined>(undefined);
 const alive=useRef(false),locked=useRef(false),sequence=useRef(0),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),pendingRequest=useRef<{action:TutorAction;key:string}|null>(null),expandHint=useRef(false),levelRef=useRef(0);
 const storageKey=`sushua:unified-tutor:${adapter.key}`;
 const hint=items.find(item=>item.state==='succeeded'&&item.output?.kind==='hint');
 const hintOutput=hint?.output as TutorHint|undefined;
 const base=items.find(item=>item.mode==='explain'&&item.state==='succeeded'&&item.output?.kind==='lesson');
 const following=items.filter(item=>item.mode!=='explain'&&item.mode!=='hint'&&item.state==='succeeded');
 const failure=items.find((i,index)=>items.findIndex(candidate=>candidate.mode===i.mode)===index&&['failed','dead_lettered','cancelled'].includes(i.state)&&(answered?i.mode!=='hint':i.mode==='hint'));
 const running=items.find(item=>['queued','running','cancel_requested'].includes(item.state));
 const workMode=running?.mode??pendingRequest.current?.action.mode;
 const loadingLabel=running?.progress?.label??(workMode==='drill'||workMode==='check'?'正在准备新题，并独立核对答案…':workMode==='hint'?'正在准备提示…':workMode==='example'?'正在寻找合适的例子…':workMode==='clarify'?'正在把这一步讲清楚…':'正在整理讲解…');
 const disabled=busy||!!running||pending||!ready;
 function rememberLevel(value:number){levelRef.current=value;setLevel(value);hintCallback.current(value);try{localStorage.setItem(`${storageKey}:level`,String(value));}catch{}}
 async function refresh(){
  const request=++sequence.current;const result=await current.current.read();if(!alive.current||request!==sequence.current)return;
  setItems(result);setReady(true);
  const acknowledged=pendingRequest.current&&result.find(item=>item.requestKey===pendingRequest.current?.key);
  if(acknowledged){pendingRequest.current=null;try{localStorage.removeItem(`${storageKey}:pending`);}catch{}setError('');}
  else if(pendingRequest.current&&!locked.current)setError('上次操作尚未确认，请重试。');

  if(result.some(i=>i.mode==='explain'&&i.state==='succeeded'))setOpen(true);
  if(expandHint.current&&result.some(i=>i.mode==='hint'&&i.state==='succeeded')){expandHint.current=false;if(!answeredRef.current)rememberLevel(Math.max(1,levelRef.current));}
  if(initialRead.current){
   initialRead.current=false;
   if(startOnOpen&&!pendingRequest.current&&!pending&&!result.some(item=>['queued','running','cancel_requested','failed','dead_lettered','cancelled'].includes(item.state))){
    if(!answeredRef.current&&result.some(item=>item.state==='succeeded'&&item.output?.kind==='hint'))rememberLevel(Math.max(1,levelRef.current));
    else if(!result.some(item=>item.mode===(answeredRef.current?'explain':'hint')&&item.state==='succeeded'))void generate({mode:answeredRef.current?'explain':'hint'});
   }
  }
  clearTimeout(timer.current);
  if(result.some(i=>['queued','running','cancel_requested'].includes(i.state)))timer.current=setTimeout(()=>void refresh().catch(()=>{if(alive.current)setError('辅导状态暂时无法读取，请重试。');}),1000);
 }
 useEffect(()=>{
  alive.current=true;initialRead.current=true;setItems([]);setReady(false);setOpen(false);setError('');pendingRequest.current=null;
  let count=0;try{const raw=Number(localStorage.getItem(`${storageKey}:level`));count=raw===1||raw===2?raw:0;const saved=JSON.parse(localStorage.getItem(`${storageKey}:pending`)??'null');if(saved&&typeof saved.key==='string'&&saved.action){pendingRequest.current=saved;}}catch{}
  const resume=()=>{if(!document.hidden)void refresh().catch(()=>{if(alive.current)setError('辅导状态暂时无法读取，请重试。');});};
  document.addEventListener('visibilitychange',resume);window.addEventListener('focus',resume);window.addEventListener('pageshow',resume);
  rememberLevel(count);void refresh().catch(()=>{if(alive.current)setError('辅导状态暂时无法读取，请重试。');});
  return()=>{alive.current=false;clearTimeout(timer.current);document.removeEventListener('visibilitychange',resume);window.removeEventListener('focus',resume);window.removeEventListener('pageshow',resume);};
  // The adapter key includes learner, question and round; callbacks use refs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[storageKey]);
 async function generate(action:TutorAction,retry=false){
  if(locked.current||pending)return;locked.current=true;setBusy(true);setError('');setErrorCode(undefined);
  if(action.mode==='hint')expandHint.current=true;else setOpen(true);
  if(!retry||!pendingRequest.current)pendingRequest.current={action,key:uuidv7()};
  const saved=pendingRequest.current;try{try{localStorage.setItem(`${storageKey}:pending`,JSON.stringify(saved));}catch{}
   await current.current.generate(saved.action,saved.key);if(!alive.current)return;pendingRequest.current=null;try{localStorage.removeItem(`${storageKey}:pending`);}catch{}await refresh();
  }catch(e){try{await refresh();}catch{}if(alive.current&&pendingRequest.current){setError(e instanceof Error?e.message:'本次辅导未完成，请重试。');setErrorCode(e&&typeof e==='object'&&'code' in e?String(e.code):undefined);}}
  finally{locked.current=false;if(alive.current)setBusy(false);}
 }
 async function submitDrill(item:TutorItem){if(locked.current||!selected[item.id])return;locked.current=true;setBusy(true);setError('');setErrorCode(undefined);try{await current.current.answer(item.id,selected[item.id]);if(alive.current)await refresh();}catch(e){if(alive.current)setError(e instanceof Error?e.message:'提交未完成，请重试。');}finally{locked.current=false;if(alive.current)setBusy(false);}}
 const levels=hintOutput?.levels??(hintOutput?[hintOutput.text,HINTS[hintOutput.strategy][1]]:[]);
 function requestHint(){if(hint)rememberLevel(Math.max(levelRef.current,1));else void generate({mode:'hint'});}
 const viewSource=onViewSource?<button className={button} data-ai-fallback-action="view_source" onClick={onViewSource}>{uiText("查看原文")}</button>:null;
 const recovery=error?<AiDegradedState code={errorCode} detail={aiFallbackKind(errorCode)==='unavailable'?error:undefined}><button className={button} disabled={busy||pending} onClick={()=>pendingRequest.current?void generate(pendingRequest.current.action,true):void refresh().then(()=>setError('')).catch(()=>setError('仍未能读取，请稍后重试。'))}>{uiText("重试")}</button>{viewSource}</AiDegradedState>:failure?<AiDegradedState code={failure.error??undefined}><button className={button} disabled={disabled} onClick={()=>void generate(failure.retryRequest??{mode:failure.mode})}>{uiText("重新生成")}</button>{viewSource}</AiDegradedState>:null;
 const queued=running?.state==='running'&&running?.progress?.stage==='capacity';
 const loading=!error&&(busy||running)&&(queued?<QueueNotice/>:<TutorLoading title={workMode==='check'?uiText("理解检测"):uiText("AI 解析")} standalone={false} label={loadingLabel}/>);
 const followupLoading=!!base&&workMode!==undefined&&workMode!=='explain';

 return <section aria-label={uiText("AI 学习辅导")} className="mt-3">
  {!ready&&!error&&<LoadingState label={uiText("正在读取辅导记录…")}/>}
  {ready&&!answered&&!(level>0&&hint)&&!busy&&!running&&!recovery?<button className="study-ai-trigger" disabled={disabled} onClick={requestHint}><TeacherFace size={24}/>{uiText("获取提示")}</button>:ready&&answered&&!open&&!failure&&!error&&!busy&&!running?<button className="study-ai-trigger" disabled={disabled} onClick={()=>void generate({mode:'explain'})}><TeacherFace size={24}/>{uiText("查看 AI 解析")}</button>:null}
  {!answered&&level>0&&hint&&<TutorCard title={hintOutput?.fallback?uiText("学习提示"):uiText("AI 提示")} action={<span className="text-xs text-ink-soft">{level} / 2</span>}><HintContent fallback={hintOutput?.fallback} levels={levels} level={level} pending={pending} onMore={()=>rememberLevel(2)}/>{!hintOutput?.fallback&&<AiReplyRating surface="tutor.hint" targetKey={hint.id}/>}</TutorCard>}
  {!error&&(busy||running)&&!base&&(queued?<QueueNotice/>:<TutorLoading title={answered?uiText("AI 解析"):uiText("AI 提示")} label={loadingLabel}/>)}
  {!base&&recovery}
  {answered&&open&&base&&<TutorCard title={uiText("AI 解析")} loading={(busy||!!running)&&!followupLoading} action={!recovery&&!busy&&!running?<button className="tutor-text-action" disabled={disabled} onClick={()=>void generate({mode:'explain'})}><span aria-hidden="true">↻</span>{uiText("重新生成")}</button>:null}>
   <div className="space-y-4">{recovery}{!followupLoading&&loading} {base.output?.kind==='lesson'&&<>
    {normalizeAnswerDoubt(base.output.doubt)&&<p className="rounded-lg border border-warn/20 bg-warn-soft p-3 text-sm"><strong>{uiText("答案存疑：")}</strong>{normalizeAnswerDoubt(base.output.doubt)}</p>}
    <Lesson item={base} disabled={disabled} generate={generate} userChoice={userChoice}/>
    {!!base.output.possibleCauses.length&&<details className="rounded-lg bg-pine-soft/60 p-3"><summary className="min-h-11 cursor-pointer text-sm font-medium text-pine">{uiText("🧩 可能卡在哪里？由你确认")}</summary>{base.output.possibleCauses.map(c=><div className="mt-2" key={c.code}><p className="text-sm">{c.message}</p><button className={`${button} mt-2`} disabled={disabled} onClick={()=>void generate({mode:'drill',parentId:base.id,causeCode:c.code})}>{uiText("是这个原因，练一道")}</button></div>)}</details>}
    <button className={button} disabled={disabled} onClick={()=>void generate({mode:'check',parentId:base.id})}>{uiText("🎯 用一题检查是否理解")}</button>
    {followupLoading&&workMode==='check'&&loading}
   </>}
   {following.slice().reverse().map(item=>item.output?.kind==='lesson'?<div key={item.id} className="border-t border-line pt-4"><p className="mb-3 text-xs text-ink-soft">{item.mode==='example'?uiText("🌰 换个例子"):uiText("💡 这一步的进一步讲解")}</p><Lesson item={item} disabled={disabled} generate={generate} userChoice={userChoice}/></div>:item.output?.kind==='drill'?<div key={item.id} className="border-t border-line pt-4"><h3 className="text-sm font-medium text-pine">{item.mode==='check'?uiText("🎯 理解检测"):uiText("✍️ 针对这一点，再练一道")}</h3><p className="mt-1 text-xs text-ink-soft">{uiText("AI 随堂练习 · 单独记录")}</p><fieldset className="mt-3" disabled={busy||!!item.selectedAnswer}><legend className="whitespace-pre-wrap text-sm font-medium">{item.output.stem}</legend>{item.output.options?.map(o=><label key={o.id} className="mt-2 flex min-h-11 items-start gap-3 rounded-lg border border-line p-3 text-sm"><input className="mt-1 accent-pine" type="radio" name={`drill:${item.id}`} checked={(item.selectedAnswer??selected[item.id])===o.id} value={o.id} onChange={()=>setSelected(s=>({...s,[item.id]:o.id}))}/><span>{o.id} · {o.text}</span></label>)}</fieldset>{!item.selectedAnswer?<button className={`${button} mt-3`} disabled={busy||!selected[item.id]} onClick={()=>void submitDrill(item)}>{uiText("确认答案")}</button>:<div role="status" className="mt-3 text-sm"><p className={item.correct?'text-ok':'text-bad'}>{item.correct?uiText("回答正确"):uiText("答错了")} {uiText("· 正确答案：")}{item.output.answer?.join('、')}</p><div className="mt-2 space-y-2 leading-relaxed">{lessonLines(item.output.explanation??'').map((line,index)=><p key={index}>{line}</p>)}</div><TutorEvidence sources={item.sources??[]} indices={item.output.sourceIndices??[]}/></div>}</div>:null)}
   {followupLoading&&workMode!=='check'&&loading}
   <p className="text-right text-xs text-ink-soft">{uiText("内容由 AI 生成，仅供参考")}</p>
   <AiReplyRating surface="tutor.explain" targetKey={base.id}/>
   </div>
  </TutorCard>}
 </section>;
}
function Lesson({item,disabled,generate,userChoice}:{item:TutorItem;disabled:boolean;generate(action:TutorAction):Promise<void>;userChoice?:string[]}){
 const uiText = useUiText();

 const lesson=item.output as TutorLesson;
 return <>{item.mode!=='explain'&&<p className="text-sm leading-relaxed whitespace-pre-wrap">{lesson.summary}</p>}{lesson.steps.map((step,index)=>{
  const memo=step.title.includes('速记'),traps=step.title.includes('干扰');
  return <article key={step.id} className={`ai-section ${memo?'relative mt-2 rounded-lg border border-dashed border-pine/40 bg-pine-soft/60 px-3.5 py-3':''}`}>
   {memo?<h3 className="absolute -top-2 left-3 rounded bg-card px-1.5 text-[11px] font-medium text-pine">{uiText("📌 速记")}</h3>:<SectionLabel tone={traps?'bad':index===0?'ok':'pine'}>{uiText(step.title)}</SectionLabel>}
   <div className={memo?'font-display text-sm font-medium leading-relaxed text-pine-deep':'space-y-2 text-sm leading-relaxed'}>{lessonLines(step.body).map((line,i)=>{
    const match=traps?line.match(/^\s*([A-H])(?:\s*[：:.、]\s*|\s+)(.*)$/):null;const mine=!!match&&!!userChoice?.includes(match[1]);
    return <div key={i} className={`flex items-start gap-2 ${traps?'rounded-lg px-2 py-1.5 text-[13px] text-ink-soft':''} ${mine?'bg-bad-soft/60':''}`}>
     {match?<span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-medium ${mine?'bg-bad text-white':'bg-paper text-ink-soft'}`}>{match[1]}</span>:!memo&&index===0&&i===0?<span aria-hidden="true" className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ok-soft text-[10px] text-ok">✓</span>:null}
     <p className="whitespace-pre-wrap">{mine&&<span className="mr-1.5 rounded bg-bad-soft px-1 py-0.5 text-[10px] font-medium text-bad">{uiText("你选的")}</span>}{match?match[2]:line.replace(/^\s*[-*]\s+/,'• ')}</p>
    </div>;
   })}</div>
   <TutorEvidence sources={item.sources??[]} indices={step.sourceIndices}/><details className="tutor-followup"><summary>{uiText("继续理解这一点")}</summary><div className="tutor-followup-actions"><button disabled={disabled} onClick={()=>void generate({mode:'clarify',parentId:item.id,stepId:step.id})}>{uiText("这一步没懂")}</button><button disabled={disabled} onClick={()=>void generate({mode:'example',parentId:item.id,stepId:step.id})}>{uiText("换个例子")}</button><button disabled={disabled} onClick={()=>void generate({mode:'drill',parentId:item.id,stepId:step.id})}>{uiText("再练一道")}</button></div></details>
  </article>;
 })}</>;
}

export function TutorEvidence({sources,indices}:{sources:TutorSource[];indices:number[]}){
 const uiText = useUiText();
if(!sources.length||!indices.length)return null;return <details className="mt-2"><summary className="min-h-11 cursor-pointer text-xs text-pine">{uiText("查看原文")}</summary>{indices.map(index=>{const source=sources[index];return source?<blockquote className="mt-2 border-l-2 border-pine pl-3 text-sm" key={index}><p className="text-xs text-ink-soft">{uiText("资料第")}{source.pageNumber} {uiText("页")}</p><p className="mt-1 whitespace-pre-wrap">{source.sourceQuote}</p><a href={`/source-review/${source.documentVersionId}?block=${source.blockId}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-pine underline">{uiText("定位原文（新标签页）")}</a></blockquote>:null;})}</details>;}
