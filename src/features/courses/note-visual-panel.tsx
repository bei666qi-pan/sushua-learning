'use client';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useEffect,useRef,useState} from 'react';
import {ToggleGroup} from 'radix-ui';
import type {ECharts} from 'echarts';
import {Play,Pause,RotateCcw,Maximize2} from 'lucide-react';
import {AiActivity} from '@/components/ui/ai-activity';
import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {courseRequest} from './client';
import {validateVisualOption,visualParameters,type NoteVisualDefinition,type NoteVisualRecord,type VisualViewport} from './note-visual-contract';
import {mixedUnitFacts,type VisualFacts} from './note-visual-facts';
import {presentNoteVisual,visualChoices,visualParameterLabel,visualPlaybackParameter,noteVisualRecovery} from './note-visual-presentation';

/** One coalescing worker serves the inline and enlarged views. */
function useVisualOption(definition:NoteVisualDefinition|undefined,parameters:Record<string,number>,active:boolean,viewport:VisualViewport){
 const worker=useRef<Worker|undefined>(undefined),prepared=useRef(false),busy=useRef(false),sequence=useRef(0),lastKey=useRef(''),latest=useRef({parameters,viewport}),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 latest.current={parameters,viewport};
 const [option,setOption]=useState<Record<string,unknown>>(),[error,setError]=useState(''),[recovery,setRecovery]=useState(0);
 const send=useCallback(()=>{
  if(!definition||!worker.current||!prepared.current||busy.current)return;
  const values=visualParameters(definition,latest.current.parameters),key=JSON.stringify([values,latest.current.viewport]);if(key===lastKey.current)return;
  busy.current=true;lastKey.current=key;const current=++sequence.current;
  worker.current.postMessage({sequence:current,definition,parameters:values,viewport:latest.current.viewport});
  timer.current=setTimeout(()=>{worker.current?.terminate();worker.current=undefined;busy.current=false;setError('这张图暂时无法更新，已保留文字和上次结果。');},5000);
 },[definition]);
 useEffect(()=>{
  if(!active||!definition)return;
  let alive=true;setError('');lastKey.current='';busy.current=false;prepared.current=false;
  const instance=new Worker(new URL('./note-visual.worker.ts',import.meta.url),{type:'module'});worker.current=instance;
  timer.current=setTimeout(()=>{instance.terminate();worker.current=undefined;setError('图解加载较慢，请重新加载。');},30000);
  instance.onmessage=(event:MessageEvent<{type?:string;sequence?:number;option?:Record<string,unknown>;error?:string}>)=>{
   if(!alive)return;
   if(event.data.type==='ready'){clearTimeout(timer.current);prepared.current=true;send();return;}
   if(event.data.type==='unavailable'){clearTimeout(timer.current);setError(event.data.error??'这张图暂时无法加载。');instance.terminate();worker.current=undefined;return;}
   if(event.data.sequence!==sequence.current)return;
   clearTimeout(timer.current);busy.current=false;
   if(event.data.error){setError(event.data.error);instance.terminate();worker.current=undefined;return;}
   if(JSON.stringify([visualParameters(definition,latest.current.parameters),latest.current.viewport])!==lastKey.current){send();return;}
   try{setOption(validateVisualOption(event.data.option));setError('');}catch{setError('这张图暂时无法显示，文字说明仍已保留。');}
  };
  instance.onerror=()=>{if(alive){clearTimeout(timer.current);busy.current=false;setError('这张图暂时无法加载。');instance.terminate();worker.current=undefined;}};
  send();
  return()=>{alive=false;clearTimeout(timer.current);instance.terminate();if(worker.current===instance)worker.current=undefined;busy.current=false;prepared.current=false;};
 },[active,definition,send,recovery]);
 useEffect(()=>{if(active)send();},[parameters,viewport,active,send]);
 return {option,error,reload:()=>setRecovery(n=>n+1)};
}

function VisualNotes({notes=[],sections=[]}:{notes?:string[];sections?:Array<{heading:string;lines:string[];supplemental:boolean}>}){
 const uiText = useUiText();

 return <>{notes.length>0&&<div className="note-visual-notes">{notes.map(line=><p key={line}>{line}</p>)}</div>}{sections.map((section,i)=>{
  const body=<div className="note-visual-note-section"><strong>{section.heading}</strong>{section.lines.map((line,index)=><p key={index}>{line}</p>)}</div>;
  return section.supplemental?<details key={i} className="note-visual-details"><summary>{uiText("资料说明")}</summary>{body}</details>:<React.Fragment key={i}>{body}</React.Fragment>;
 })}</>;
}
function VisualFactsContent({facts,sections}:{facts:VisualFacts;sections?:Array<{heading:string;lines:string[];supplemental:boolean}>}){
 return <div className="note-visual-facts"><dl style={{'--fact-columns':facts.items.length<=3?facts.items.length:2} as React.CSSProperties}>{facts.items.map((item,i)=><div key={i}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl><VisualNotes notes={facts.notes} sections={sections}/></div>;
}

function VisualCanvas({definition,option,active,reset,error,onReload,onViewport}:{definition:NoteVisualDefinition;option?:Record<string,unknown>;active:boolean;reset:number;error:string;onReload:()=>void;onViewport:(size:VisualViewport)=>void}){
 const uiText = useUiText();

 const ref=useRef<HTMLDivElement>(null),viewportRef=useRef<HTMLDivElement>(null),size=useRef<VisualViewport>({width:300,height:260}),chart=useRef<ECharts|undefined>(undefined),latest=useRef({option,definition});
 latest.current={option,definition};
 const facts=definition.facts??mixedUnitFacts(option),factMode=!!facts;
 const [renderError,setRenderError]=useState(''),[painted,setPainted]=useState(false),[presentation,setPresentation]=useState<ReturnType<typeof presentNoteVisual>>();
 const draw=useCallback(()=>{
  if(!chart.current||!latest.current.option)return;
  try{
   const view=presentNoteVisual(latest.current.option,latest.current.definition.title,size.current.width,size.current.height);
   const canvas=view.canvas??size.current;
   if(ref.current){ref.current.style.width=canvas.width+'px';ref.current.style.height=canvas.height+'px';}
   chart.current.resize(canvas);
   chart.current.setOption(view.option,true);setPresentation(view);setRenderError('');setPainted(true);
  }catch{setRenderError('这张图暂时无法显示。');}
 },[]);
 useEffect(()=>{
  if(!active||!ref.current||!viewportRef.current||factMode)return;
  let alive=true;const target=ref.current;setPainted(false);
  const resize=()=>{const width=Math.round(viewportRef.current?.clientWidth??0),height=Math.round(parseFloat(getComputedStyle(target).minHeight)||260);if(!width||!height)return;size.current={width,height};onViewport(size.current);draw();};
  const observer=new ResizeObserver(resize);observer.observe(viewportRef.current);resize();
  void import('echarts').then(echarts=>{if(!alive)return;chart.current=echarts.init(target,undefined,{renderer:'svg'});resize();}).catch(()=>{if(alive)setRenderError('这张图暂时无法加载。');});
  return()=>{alive=false;observer.disconnect();chart.current?.dispose();chart.current=undefined;};
 },[active,draw,onViewport,factMode]);
 useEffect(()=>{if(active)draw();},[option,reset,active,draw]);
 const failure=error||renderError;
 if(facts){const view=!definition.facts&&option?presentNoteVisual(option,definition.title,300):undefined;return <VisualFactsContent facts={definition.facts??{...facts,notes:view?.notes??[]}} sections={view?.sections}/>;}
 return <div className="note-visual-canvas-frame">
  {presentation?.subtitles.map(line=><p key={line} className="note-visual-subtitle">{line}</p>)}
  <div ref={viewportRef} className="note-visual-viewport" tabIndex={presentation?.canvas&&presentation.canvas.width>size.current.width?0:undefined} aria-label={presentation?.canvas&&presentation.canvas.width>size.current.width?uiText("可横向滚动的图解"):undefined}><div ref={ref} className="note-visual-canvas" role="img" aria-label={definition.title+'：'+definition.description}/></div>
  {(!option||!painted)&&!failure&&<p role="status" className="note-visual-loading">{uiText("正在加载图解…")}</p>}
  {painted&&!failure&&<>{!!presentation?.references.length&&<div className="note-visual-references">{presentation.references.map((item,i)=><span key={i}><i style={{borderColor:item.color}} aria-hidden="true"/>{item.text}</span>)}</div>}<VisualNotes notes={presentation?.notes} sections={presentation?.sections}/></>}
  {failure&&<div role="status" className="note-visual-failure"><p>{uiText.error(failure)}</p><p>{definition.description}</p><Button size="sm" variant="ghost" onClick={onReload}>{uiText("重新加载")}</Button></div>}
 </div>;
}

export function NoteVisualPanel({workspaceId,id,title,description,visible=true}:{workspaceId:string;id:string;title:string;description:string;visible?:boolean}){
 const uiText = useUiText();

 const expandTrigger=useRef<HTMLButtonElement>(null),requestInFlight=useRef(false),retryKey=useRef<string|undefined>(undefined),revision=useRef(0);
 const [requesting,setRequesting]=useState(false);
 const [connection,setConnection]=useState<'reconnecting'|'failed'>();
 const [record,setRecord]=useState<NoteVisualRecord>(),[error,setError]=useState(''),[values,setValues]=useState<Record<string,number>>({}),[playing,setPlaying]=useState(false),[expanded,setExpanded]=useState(false),[reset,setReset]=useState(0),[active,setActive]=useState(true),[retrying,setRetrying]=useState(false);
 const latest=useRef(record);latest.current=record;
 const [viewport,setViewport]=useState<VisualViewport>({width:900,height:480});
 const resize=useCallback((size:VisualViewport)=>setViewport(previous=>previous.width===size.width&&previous.height===size.height?previous:size),[]);
 useEffect(()=>{
  if(!visible)return;
  let alive=true,reading=false,timer:ReturnType<typeof setTimeout>|undefined,failures=0;
  const controller=new AbortController();
  const read=async()=>{if(reading||!alive||requestInFlight.current)return;reading=true;const current=revision.current;try{
   const result=await courseRequest<NoteVisualRecord>(workspaceId,'note-visuals/'+id,undefined,undefined,undefined,controller.signal);
   if(!alive||current!==revision.current)return;setRecord(result);setError('');setConnection(undefined);failures=0;
   if(result.definition&&result.definition.code!==latest.current?.definition?.code){setValues(visualParameters(result.definition));setPlaying(false);}
   if(['queued','running'].includes(result.state)&&document.visibilityState==='visible')timer=setTimeout(()=>void read(),2000);
  }catch(cause){if(!alive||controller.signal.aborted||current!==revision.current)return;const terminal=['not_found','sources_not_ready'].includes((cause as {code?:string}).code??'');setConnection(terminal?'failed':'reconnecting');setError((cause as Error).message);if(document.visibilityState==='visible'&&!terminal)timer=setTimeout(()=>void read(),Math.min(30000,2000*2**failures++));}finally{reading=false;}};
  const pageVisibility=()=>{const shown=document.visibilityState==='visible';setActive(shown);clearTimeout(timer);if(!shown)setPlaying(false);else if(!latest.current||['queued','running'].includes(latest.current.state))void read();};pageVisibility();document.addEventListener('visibilitychange',pageVisibility);
  return()=>{alive=false;clearTimeout(timer);controller.abort();document.removeEventListener('visibilitychange',pageVisibility);};
 },[workspaceId,id,retrying,visible]);
 const definition=record?.definition,recovery=noteVisualRecovery(record);
 const visual=useVisualOption(definition,values,active&&(visible||expanded)&&!definition?.facts,viewport);
 const factMode=!!(definition?.facts??mixedUnitFacts(visual.option)),playback=definition&&!factMode?visualPlaybackParameter(definition):undefined;
 const changed=definition?.parameters.some(p=>(values[p.key]??p.value)!==p.value);
 useEffect(()=>{if(factMode){setPlaying(false);if(changed&&definition)setValues(visualParameters(definition));}},[factMode,changed,definition]);
 useEffect(()=>{if(visual.error)setPlaying(false);},[visual.error]);
 useEffect(()=>{if(!visible)setPlaying(false);},[visible]);
 useEffect(()=>{if(!playing||!active||!visible||!playback)return;const p=playback,key=p.key;const timer=setInterval(()=>setValues(previous=>{const next=(previous[key]??p.value)+(p.max-p.min)/120;if(next>=p.max){setPlaying(false);return {...previous,[key]:p.max};}return {...previous,[key]:next};}),50);return()=>clearInterval(timer);},[playing,active,visible,playback]);
 async function regenerate(){
  if(requestInFlight.current)return;
  requestInFlight.current=true;revision.current++;setRequesting(true);setError('');setConnection(undefined);setPlaying(false);
  retryKey.current??=crypto.randomUUID();
  try{setRecord(await courseRequest<NoteVisualRecord>(workspaceId,'note-visuals/'+id,{},retryKey.current));retryKey.current=undefined;}
  catch{setError(definition?'暂时没能更新图解，请重试。原图仍可查看。':'暂时没能生成图解，请重试。正文仍可阅读。');}
  finally{requestInFlight.current=false;setRequesting(false);setRetrying(v=>!v);}
 }
 function resetValues(){if(definition)setValues(visualParameters(definition));setPlaying(false);setReset(n=>n+1);}
 const continuous=definition?.parameters.some(p=>!visualChoices(p));
 const controlsBody=definition&&!factMode&&definition.parameters.length>0&&<div className="note-visual-controls">{definition.parameters.map(p=>{
  const choices=visualChoices(p),label=visualParameterLabel(p),value=values[p.key]??p.value,disabled=!visual.option||!!visual.error;
  const update=(next:number)=>{setPlaying(false);setValues(previous=>({...previous,[p.key]:next}));};
  return <div className="note-visual-parameter" key={p.key}>
   <div className="note-visual-parameter-label"><span>{label}</span>{!choices&&<output>{Number(value.toFixed(3))}</output>}</div>
   {choices?<ToggleGroup.Root type="single" className="note-visual-choices" aria-label={label} value={String(value)} disabled={disabled} onValueChange={next=>{if(next)update(Number(next));}}>{choices.map(choice=><ToggleGroup.Item key={choice.value} value={String(choice.value)}>{choice.label}</ToggleGroup.Item>)}</ToggleGroup.Root>:<input aria-label={label} disabled={disabled} type="range" min={p.min} max={p.max} step={p.step} value={value} onChange={event=>update(Number(event.target.value))}/>}
  </div>;
 })}{(playback||continuous)&&<div className="note-visual-playback">{playback&&<Button variant="ghost" size="sm" disabled={!visual.option||!!visual.error} onClick={()=>{if(!playing&&(values[playback.key]??playback.value)>=playback.max)setValues(v=>({...v,[playback.key]:playback.min}));setPlaying(v=>!v);}}>{playing?<Pause/>:<Play/>}{playing?uiText("暂停"):uiText("播放")}</Button>}{continuous&&<Button variant="ghost" size="sm" disabled={!changed} onClick={resetValues}><RotateCcw/>{uiText("重置")}</Button>}</div>}</div>;

 const controls=controlsBody&&(continuous||definition!.parameters.length>1?<details className="note-visual-adjustments" onToggle={event=>{if(!event.currentTarget.open)setPlaying(false);}}><summary>{uiText("调整参数")}</summary>{controlsBody}</details>:controlsBody);

 const pending=requesting||connection!=='failed'&&['queued','running'].includes(record?.state??'');
 return <figure className="note-visual-panel"><header><figcaption title={title}>{title}</figcaption><div className="note-visual-actions">
   {(pending||definition||record?.state==='complete')&&<div className="note-visual-generation">
    {(definition||record?.state==='complete')&&<Button variant="ghost" size="sm" className="note-visual-regenerate" aria-label={uiText("重新生成图解")} data-loading={pending} aria-hidden={pending||undefined} disabled={pending} onClick={()=>void regenerate()}><RotateCcw data-icon="inline-start"/>{uiText("重做")}</Button>}
    {pending&&<AiActivity variant="compact" state={requesting?'running':connection==='reconnecting'?'reconnecting':record?.state==='queued'?'queued':'running'} label={requesting?uiText("正在提交"):connection==='reconnecting'?uiText("正在连接"):record?.state==='queued'?uiText("正在准备"):definition?uiText("正在重做"):uiText("正在生成")}/>}
   </div>}
   {definition&&<Button variant="ghost" size="icon" ref={expandTrigger} aria-label={uiText("放大")+title} onClick={()=>setExpanded(true)}><Maximize2/></Button>}
  </div></header>
  {definition?<><VisualCanvas definition={definition} option={visual.option} error={visual.error} onReload={visual.reload} onViewport={resize} active={active&&visible&&!expanded} reset={reset}/>{controls}</>:<p className="note-visual-fallback">{recovery?.message??description}</p>}
  {error&&!pending&&<p role="status" className="note-visual-error">{uiText.error(error)}</p>}
  {recovery&&!pending&&<div className="note-visual-recovery">{definition&&<p role="status">{recovery.message}</p>}<Button variant="ghost" size="sm" disabled={requesting} onClick={()=>void regenerate()}>{uiText("重新生成")}</Button></div>}
  <Dialog open={expanded} onOpenChange={setExpanded}><DialogContent className={cn('note-visual-dialog',factMode&&'note-visual-facts-dialog')} onCloseAutoFocus={event=>{event.preventDefault();expandTrigger.current?.focus({preventScroll:true});}}><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription className="sr-only">{description}</DialogDescription></DialogHeader>{definition&&<><VisualCanvas definition={definition} option={visual.option} error={visual.error} onReload={visual.reload} onViewport={resize} active={active&&expanded} reset={reset}/>{controls}</>}</DialogContent></Dialog>
 </figure>;
}
