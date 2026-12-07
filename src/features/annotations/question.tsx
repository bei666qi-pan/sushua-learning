'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import dynamic from 'next/dynamic';
import {Popover} from 'radix-ui';
import {ChevronUp,Eraser,Eye,EyeOff,Hand,Highlighter,MoreHorizontal,Palette,PenLine,Redo2,Trash2,Undo2} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {ActionMenu,ActionMenuItem} from '@/components/ui/action-menu';
import {useStudyLibrary} from '@/features/workspace/use-study-library';
import {annotationSession,useAnnotations,resumePendingAnnotations,acceptAnnotationClaim} from './provider';
import {createHistory,emptyDocument,hitStroke,questionFingerprintInput,scopeKey,visibleStrokes,type AnnotationOperation,type AnnotationScope,type Stroke} from './model';
import {anchorInkPoint,projectInkPoints,readInkGeometry,type InkGeometry} from './ink-geometry';
import type {AnnotationSnapshot} from './session';
import type {StudyQuestionData} from '../quiz/study-model';
const Canvas=dynamic(()=>import('./canvas'),{ssr:false});
export type AnnotationSource={kind:'workspace';workspaceId:string}|{kind:'bank';bankSlug:string};
type Tool='answer'|'pen'|'highlighter'|'eraser'|'move';
const EMPTY:AnnotationSnapshot={document:emptyDocument(),status:'loading',ready:false,error:''};
const noopSubscribe=()=>()=>{};
export function AnnotatedQuestion(props:{source?:AnnotationSource;question:StudyQuestionData;onModeChange(active:boolean):void;header?:React.ReactNode;children:React.ReactNode}){
 const {enabled}=useAnnotations();
 if(!enabled||!props.source)return <>{props.header}{props.children}</>;
 return <QuestionScope {...props} source={props.source}/>;
}
function QuestionScope({source,question,onModeChange,header,children}:{source:AnnotationSource;question:StudyQuestionData;onModeChange(active:boolean):void;header?:React.ReactNode;children:React.ReactNode}){
 const [bankScope,setBankScope]=useState<{input:string;scope:AnnotationScope}|null>(null),fingerprint=questionFingerprintInput(question);
 const slug=source.kind==='bank'?source.bankSlug:'';
 useEffect(()=>{if(!slug)return;let live=true;void crypto.subtle.digest('SHA-256',new TextEncoder().encode(fingerprint)).then(bytes=>{if(live)setBankScope({input:fingerprint,scope:{kind:'bank',bankSlug:slug,questionId:Number(question.id),contentHash:Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')}});});return()=>{live=false;};},[slug,question.id,fingerprint]);
 const scope=source.kind==='workspace'?{kind:'workspace' as const,workspaceId:source.workspaceId,versionId:question.versionId}:bankScope?.input===fingerprint?bankScope.scope:null;
 return <QuestionPaper key={scope?scopeKey(scope):'loading'} scope={scope} onModeChange={onModeChange} header={header} text={question.stem+question.options.map(o=>o.label).join('')}>{children}</QuestionPaper>;
}
function QuestionPaper({scope,onModeChange,text,header,children}:{scope:AnnotationScope|null;onModeChange(active:boolean):void;text:string;header?:React.ReactNode;children:React.ReactNode}){
 const uiText = useUiText();

 const library=useStudyLibrary(false),{authEnabled}=useAnnotations();
 const [resolved,setResolved]=useState<{id:string;kind:string}|null>(null),[loadError,setLoadError]=useState(''),[retry,setRetry]=useState(0);
 const key=scope?scopeKey(scope):'';
 useEffect(()=>{if(!scope||library.learnerId)return;const abort=new AbortController();const headers:Record<string,string>={};try{if(scope.kind==='bank'){const owner=localStorage.getItem(`sushua:owner:${scope.bankSlug}`);if(owner)headers['x-owner-key']=owner;}}catch{}
  void fetch('/api/v1/annotations?scope='+encodeURIComponent(JSON.stringify(scope)),{headers,signal:abort.signal}).then(async r=>{const b=await r.json();if(!r.ok)throw Error('标记暂时无法读取');setResolved({id:b.meta.learnerId,kind:b.meta.identityKind});setLoadError('');}).catch(()=>{if(!abort.signal.aborted)setLoadError('标记暂时无法读取');});return()=>abort.abort();
 // The serialized scope is the stable identity of the request.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[key,library.learnerId,retry]);
 const learnerId=library.learnerId??resolved?.id;
 const [canClaim,setCanClaim]=useState(false),[claimPending,setClaimPending]=useState(false),[claimNotice,setClaimNotice]=useState('');
 useEffect(()=>{if(learnerId)void resumePendingAnnotations(learnerId);},[learnerId]);
 useEffect(()=>{if(!authEnabled||scope?.kind!=='bank')return;const abort=new AbortController();void fetch('/api/v1/annotations/claim',{signal:abort.signal}).then(r=>r.json()).then(b=>setCanClaim(b.data?.canClaim===true)).catch(()=>{});return()=>abort.abort();},[authEnabled,key]); // eslint-disable-line react-hooks/exhaustive-deps
 const session=useMemo(()=>scope&&learnerId?annotationSession(learnerId,scope):null,[key,learnerId]); // eslint-disable-line react-hooks/exhaustive-deps
 const state=useSyncExternalStore(session?.subscribe??noopSubscribe,session?.snapshot??(()=>EMPTY),()=>EMPTY);
 const [tool,setTool]=useState<Tool>('answer'),[expanded,setExpanded]=useState(false),[hidden,setHidden]=useState(false),[color,setColor]=useState('#2563eb'),[highlightColor,setHighlightColor]=useState('#facc15'),[size,setSize]=useState(1);
 const [height,setHeight]=useState(1),[viewportWidth,setViewportWidth]=useState(640),[geometry,setGeometry]=useState<InkGeometry>(),[draft,setDraft]=useState<Stroke|null>(null),[localError,setLocalError]=useState(''),[historyVersion,setHistoryVersion]=useState(0);
 const history=useRef(createHistory()),paper=useRef<HTMLDivElement>(null),content=useRef<HTMLDivElement>(null),legacy=useRef<HTMLDivElement>(null),legacyGeometry=useRef<InkGeometry|undefined>(undefined),geometryKey=useRef(''),draftRef=useRef<Stroke|null>(null),frame=useRef<number>(0),pointers=useRef(new Map<number,{x:number;y:number}>()),erased=useRef(new Set<string>());
 const fixed=state.document.initialized,active=expanded&&tool!=='answer';
 const strokes=useMemo(()=>visibleStrokes(state.document),[state.document]);
 useEffect(()=>{if(!session)return;void session.refresh().then(()=>session.sync());const refresh=()=>{if(document.visibilityState==='visible')void session.refresh().then(()=>session.sync());};document.addEventListener('visibilitychange',refresh);window.addEventListener('online',refresh);const timer=setInterval(()=>{if(active&&document.visibilityState==='visible')refresh();},5000);return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',refresh);window.removeEventListener('online',refresh);void session.sync();};},[session,active]);
 useEffect(()=>{onModeChange(active);return()=>onModeChange(false);},[active,onModeChange]);
 useEffect(()=>{try{const value=JSON.parse(localStorage.getItem('sushua:annotation-tools:v1')??'null');if(value){if(/^#[a-f0-9]{6}$/i.test(value.color))setColor(value.color);if(/^#[a-f0-9]{6}$/i.test(value.highlightColor))setHighlightColor(value.highlightColor);if([0,1,2].includes(value.size))setSize(value.size);}}catch{}},[]);
 useEffect(()=>{try{localStorage.setItem('sushua:annotation-tools:v1',JSON.stringify({color,highlightColor,size}));}catch{}},[color,highlightColor,size]);
 const hasLegacy=strokes.some(stroke=>!stroke.anchors);
 useEffect(()=>{
  const update=()=>{if(!content.current)return;const next=readInkGeometry(content.current);legacyGeometry.current=legacy.current?readInkGeometry(legacy.current):undefined;const signature=JSON.stringify([next.width,next.height,[...next.text],next.images,legacyGeometry.current?[[...legacyGeometry.current.text],legacyGeometry.current.images]:null]);if(signature!==geometryKey.current){geometryKey.current=signature;setGeometry(next);setHeight(Math.ceil(next.height));setViewportWidth(next.width);}};
  update();const observer=typeof ResizeObserver!=='undefined'?new ResizeObserver(update):undefined;if(content.current)observer?.observe(content.current);
  const mutation=typeof MutationObserver!=='undefined'?new MutationObserver(update):undefined;if(content.current)mutation?.observe(content.current,{childList:true,characterData:true,subtree:true});
  let alive=true;void document.fonts?.ready.then(()=>{if(alive)update();});
  if(hasLegacy&&document.fonts)void import('./font').then(()=>document.fonts.load('18px "Noto Sans SC"',text)).then(()=>{if(alive)update();}).catch(()=>{});
  window.addEventListener('resize',update);return()=>{alive=false;observer?.disconnect();mutation?.disconnect();window.removeEventListener('resize',update);};
 },[text,hasLegacy]);
 const projected=useMemo(()=>geometry?strokes.map(stroke=>({...stroke,points:projectInkPoints(stroke.points,stroke.anchors,geometry,stroke.anchors?undefined:legacyGeometry.current)})):[],[strokes,geometry]);
 const projectedDraft=useMemo(()=>draft&&geometry?{...draft,points:projectInkPoints(draft.points,draft.anchors,geometry)}:null,[draft,geometry]);
 useEffect(()=>()=>{cancelAnimationFrame(frame.current);},[]);
 const choose=useCallback((next:Tool)=>{draftRef.current=null;setDraft(null);erased.current.clear();pointers.current.clear();setTool(next);setHidden(false);},[]);
 async function operation(op:AnnotationOperation){if(!session)return false;try{await session.enqueue(op);setLocalError('');return true;}catch{setLocalError('标记未能保存，请重试。');return false;}}
 async function enter(){setExpanded(true);choose('pen');if(!fixed&&!await operation({id:crypto.randomUUID(),kind:'initialize'}))choose('answer');}
 async function claim(){if(!scope||scope.kind!=='bank')return;setClaimPending(true);try{const headers:Record<string,string>={'content-type':'application/json'};const owner=localStorage.getItem(`sushua:owner:${scope.bankSlug}`);if(owner)headers['x-owner-key']=owner;const response=await fetch('/api/v1/annotations/claim',{method:'POST',headers,body:JSON.stringify({scope})});const body=await response.json();if(!response.ok)throw Error(body.error?.message??'认领未完成，请重试。');await acceptAnnotationClaim(body.data,scope);await session?.refresh();setCanClaim(false);setClaimNotice('本题标记已认领到账号');}catch(e){setClaimNotice(e instanceof Error?e.message:'认领未完成，请重试。');}finally{setClaimPending(false);}}
 async function visibility(ids:string[],visible:boolean,record=true){if(!ids.length)return;if(await operation({id:crypto.randomUUID(),kind:'visibility',ids,visible})){if(record)history.current.record(ids,visible);setHistoryVersion(v=>v+1);}}
 async function travel(redo:boolean){const value=redo?history.current.redo():history.current.undo();if(value&&!await operation({id:crypto.randomUUID(),kind:'visibility',...value})){if(redo)history.current.undo();else history.current.redo();}setHistoryVersion(v=>v+1);}
 const finish=()=>{const line=draftRef.current;draftRef.current=null;setDraft(null);if(line)void operation({id:crypto.randomUUID(),kind:'add',stroke:line}).then(ok=>{if(ok){history.current.record([line.id],true);setHistoryVersion(v=>v+1);}});if(erased.current.size){void visibility([...erased.current],false);erased.current.clear();}};
 function point(e:{clientX:number;clientY:number}){const rect=paper.current!.getBoundingClientRect();const p=[e.clientX-rect.left,e.clientY-rect.top];return [Math.max(0,Math.min(viewportWidth,p[0])),Math.max(0,Math.min(height,p[1]))] as [number,number];}
 function erase(x:number,y:number){for(const s of projected)if(hitStroke(s,x,y,10))erased.current.add(s.id);}
 function down(e:React.PointerEvent<HTMLDivElement>){if(!active||!geometry||e.button!==0)return;e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);pointers.current.set(e.pointerId,{x:e.clientX,y:e.clientY});if(pointers.current.size>1){draftRef.current=null;setDraft(null);erased.current.clear();return;}const [x,y]=point(e);if(tool==='pen'||tool==='highlighter'){draftRef.current={id:crypto.randomUUID(),tool,color:tool==='pen'?color:highlightColor,width:(tool==='pen'?[2,3,5]:[12,20,30])[size],points:[x*640/viewportWidth,y],anchors:[anchorInkPoint(x,y,geometry)]};setDraft(draftRef.current);}else if(tool==='eraser')erase(x,y);}
 function move(e:React.PointerEvent<HTMLDivElement>){const old=pointers.current.get(e.pointerId);if(!old)return;pointers.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
  const [x,y]=point(e);if(tool==='eraser'){erase(x,y);return;}const line=draftRef.current;if(!line)return;const p=line.points;if(Math.hypot(x-p[p.length-2]*viewportWidth/640,y-p[p.length-1])<1)return;
  if(p.length>=4000){finish();setLocalError('这一笔较长，已分段保存，请继续落笔。');return;}draftRef.current={...line,points:[...p,x*640/viewportWidth,y],anchors:[...(line.anchors??[]),anchorInkPoint(x,y,geometry!)]};if(!frame.current)frame.current=requestAnimationFrame(()=>{frame.current=0;setDraft(draftRef.current);});
 }
 const status=loadError||localError||({loading:'正在读取标记…',synced:'已同步',saving:'正在保存…',offline:'离线待同步',failed:'保存失败，请重试', 'identity-changed':'学习身份已变化，请刷新后继续'} as const)[state.status];
 const blocked=!state.ready||state.status==='identity-changed';
 return <section className="annotation-question" aria-label={uiText("题目与标记")}>
  <div className="practice-question-header">{header}<div className="annotation-heading">
   <Button variant="ghost" className="annotation-entry" aria-label={expanded?uiText("收起标记"):uiText("标记")} aria-expanded={expanded} onClick={()=>{if(expanded){choose('answer');setExpanded(false);}else void enter();}} disabled={blocked}><PenLine aria-hidden="true"/>{uiText("标记")}{expanded&&<ChevronUp aria-hidden="true"/>}</Button>

   <span role="status" className={(state.status==='synced'||state.status==='loading'&&state.ready)&&!loadError&&!localError?'sr-only':'annotation-save-state'}>{loadError||localError?uiText.error(status):uiText(status)}</span>
   {(loadError||localError||state.status==='failed'||state.status==='offline')&&<Button variant="ghost" onClick={()=>{setRetry(v=>v+1);void session?.sync();}}>{uiText("重试")}</Button>}
  </div></div>
  {expanded&&<div className="annotation-toolbar" aria-label={uiText("标记工具")} data-history-version={historyVersion}>
   <div className="annotation-tools">
    {([['answer','答题',null],['pen','画笔',PenLine],['highlighter','荧光笔',Highlighter],['eraser','橡皮',Eraser],['move','移动',Hand]] as const).map(([value,label,Icon])=><Button variant="ghost" size="icon" key={value} aria-label={uiText(label)} title={uiText(label)} aria-pressed={tool===value} onClick={()=>choose(value)} disabled={blocked}>{Icon?<Icon aria-hidden="true"/>:<span>{uiText("答题")}</span>}</Button>)}
    {(tool==='pen'||tool==='highlighter')&&<Popover.Root><Popover.Trigger asChild><Button variant="ghost" size="icon" aria-label={uiText("笔触设置")} title={uiText("笔触设置")} disabled={blocked}><Palette/></Button></Popover.Trigger><Popover.Portal><Popover.Content className="annotation-pen-settings" sideOffset={6} collisionPadding={12} align="end">
     <p>{uiText("颜色")}</p><div className="annotation-colors">{(tool==='highlighter'?['#facc15','#4ade80','#fb7185']:['#2563eb','#dc2626','#15803d','#334155']).map(value=><button key={value} type="button" style={{'--swatch':value} as React.CSSProperties} aria-label={uiText("颜色 {v0}", {v0: String(value)})} aria-pressed={(tool==='highlighter'?highlightColor:color)===value} onClick={()=>tool==='highlighter'?setHighlightColor(value):setColor(value)}/>)}</div>
     <p>{uiText("粗细")}</p><div className="annotation-widths">{['细','中','粗'].map((label,i)=><Button variant="ghost" key={label} aria-pressed={size===i} onClick={()=>setSize(i)}>{uiText(label)}</Button>)}</div>
    </Popover.Content></Popover.Portal></Popover.Root>}
    {strokes.length>0&&<ActionMenu trigger={<Button variant="ghost" size="icon" aria-label={uiText("更多标记操作")} title={uiText("更多标记操作")}><MoreHorizontal/></Button>}><ActionMenuItem disabled={!strokes.length||blocked} onSelect={()=>void visibility(strokes.map(s=>s.id),false)}><Trash2/>{uiText("清空本题标记")}</ActionMenuItem><ActionMenuItem onSelect={()=>{const nextHidden=!hidden;choose('answer');setHidden(nextHidden);}}>{hidden?<EyeOff/>:<Eye/>}{hidden?uiText("显示标记"):uiText("隐藏标记")}</ActionMenuItem></ActionMenu>}
   </div>
   {(history.current.canUndo||history.current.canRedo)&&<div className="annotation-toolbar-secondary">
    <div className="annotation-history">{history.current.canUndo&&<Button variant="ghost" size="icon" aria-label={uiText("撤销标记")} title={uiText("撤销标记")} disabled={!history.current.canUndo||blocked} onClick={()=>void travel(false)}><Undo2/></Button>}{history.current.canRedo&&<Button variant="ghost" size="icon" aria-label={uiText("重做标记")} title={uiText("重做标记")} disabled={!history.current.canRedo||blocked} onClick={()=>void travel(true)}><Redo2/></Button>}</div>
   </div>}
   <p className="sr-only" aria-live="polite">{tool==='answer'?uiText("点击选项作答"):tool==='move'?uiText("滚动查看题目"):uiText("正在标记，点击答题恢复选项操作")}</p>
  </div>}
  <div ref={paper} data-annotation-paper="" className="annotation-responsive-paper">
   <div ref={content} inert={active}>{children}</div>
   {geometry&&viewportWidth>1&&height>1&&!hidden&&(projected.length>0||projectedDraft)&&<Canvas strokes={projected} draft={projectedDraft} width={viewportWidth} height={height} offset={0}/>}
   {active&&tool!=='move'&&<div className={`annotation-input annotation-tool-${tool}`} onPointerDown={down} onPointerMove={move} onPointerUp={e=>{pointers.current.delete(e.pointerId);if(pointers.current.size===0)finish();if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);}} onPointerCancel={e=>{pointers.current.delete(e.pointerId);draftRef.current=null;setDraft(null);erased.current.clear();}} onLostPointerCapture={()=>{if(!pointers.current.size)finish();}}/>}
  </div>
  {hasLegacy&&<div ref={legacy} className="annotation-paper-v1 annotation-legacy-reference" aria-hidden="true" inert>{children}</div>}
  {canClaim&&<div className="annotation-heading"><span>{uiText("当前浏览器有游客标记")}</span><button type="button" disabled={claimPending} onClick={()=>void claim()}>{claimPending?uiText("正在认领…"):uiText("认领本题标记")}</button></div>}
  {claimNotice&&<p role="status" className="annotation-account-hint">{claimNotice}</p>}
  {expanded&&authEnabled&&(library.learnerId?library.identityKind==='guest':resolved?.kind==='guest')&&<p className="annotation-account-hint">{uiText("标记已关联当前游客身份，")}<a href={`/login?next=${encodeURIComponent(scope?.kind==='workspace'?`/workspaces?claim=${scope.workspaceId}`:typeof window==='undefined'?'/':window.location.pathname+window.location.search)}`}>{uiText("登录后认领")}</a>{uiText("可跨设备继续。")}</p>}
 </section>;
}
