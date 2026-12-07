'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import dynamic from 'next/dynamic';
import {Pencil,Highlighter,Eraser,Undo2,Redo2,Hand,Download} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';
import {annotationSession} from '../annotations/provider';
import {createHistory,hitStroke,visibleStrokes,type Stroke} from '../annotations/model';
import {INK_HEIGHT,inkSvg} from './notebook-ink-model';
const Canvas=dynamic(()=>import('./notebook-ink-canvas'),{ssr:false});
const colors=[['墨绿','#315f4b'],['金黄','#be984d'],['紫色','#9272b2'],['灰黑','#333c38']] as const;
export function downloadFile(name:string,body:BlobPart,type:string) {
 const url=URL.createObjectURL(new Blob([body],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function NotebookInk({workspaceId,learnerId,notebookId,cardId}:{workspaceId:string;learnerId:string;notebookId:string;cardId:string}) {
 const uiText = useUiText();

 const session=useMemo(()=>annotationSession(learnerId,{kind:'notebook',workspaceId,notebookId,cardId}),[workspaceId,learnerId,notebookId,cardId]);
 const state=useSyncExternalStore(session.subscribe,session.snapshot,session.snapshot);
 const [tool,setTool]=useState<'browse'|'pen'|'highlighter'|'eraser'>('browse'),[color,setColor]=useState<string>(colors[0][1]),[size,setSize]=useState(1),[width,setWidth]=useState(640),[draft,setDraft]=useState<Stroke|null>(null),[error,setError]=useState(''),[historyVersion,setHistoryVersion]=useState(0);
 const surface=useRef<HTMLDivElement>(null),draftRef=useRef<Stroke|null>(null),erased=useRef(new Set<string>()),activePointer=useRef<number|undefined>(undefined),history=useRef(createHistory());
 const strokes=visibleStrokes(state.document);
 useEffect(()=>{void session.refresh();const sync=()=>{void session.sync();};window.addEventListener('online',sync);const interval=setInterval(sync,15000);return()=>{clearInterval(interval);window.removeEventListener('online',sync);};},[session]);
 useEffect(()=>{const resize=()=>{if(surface.current)setWidth(surface.current.clientWidth);};resize();const observer=new ResizeObserver(resize);if(surface.current)observer.observe(surface.current);return()=>observer.disconnect();},[]);
 async function visibility(ids:string[],visible:boolean,record=true){if(!ids.length)return;try{await session.enqueue({id:crypto.randomUUID(),kind:'visibility',ids,visible});if(record)history.current.record(ids,visible);setHistoryVersion(v=>v+1);setError('');}catch{setError('这一笔尚未保存，请检查浏览器存储。');}}
 function point(e:{clientX:number;clientY:number;pressure:number;pointerType:string}):[number,number,number] {
  const rect=surface.current!.getBoundingClientRect();return [Math.max(0,Math.min(640,(e.clientX-rect.left)*640/rect.width)),Math.max(0,Math.min(INK_HEIGHT,(e.clientY-rect.top)*640/rect.width)),e.pointerType==='pen'?e.pressure:.5];
 }
 function erase(x:number,y:number){strokes.forEach(s=>{if(hitStroke(s,x,y,12))erased.current.add(s.id);});}
 function finish(){
  const stroke=draftRef.current;draftRef.current=null;setDraft(null);activePointer.current=undefined;
  if(stroke)void session.enqueue({id:crypto.randomUUID(),kind:'add',stroke}).then(()=>{history.current.record([stroke.id],true);setHistoryVersion(v=>v+1);setError('');}).catch(()=>setError('笔迹尚未保存，请检查浏览器存储。'));
  if(erased.current.size){void visibility([...erased.current],false);erased.current.clear();}
 }
 return <div className="nb-ink" data-history={historyVersion}>
  <div className="nb-ink-tools" role="toolbar" aria-label={uiText("手写工具")}>
   {([['browse','浏览',Hand],['pen','画笔',Pencil],['highlighter','荧光笔',Highlighter],['eraser','整笔擦除',Eraser]] as const).map(([id,label,Icon])=><Button key={id} variant={tool===id?'secondary':'ghost'} size="icon" aria-label={uiText(label)} aria-pressed={tool===id} onClick={()=>{finish();setTool(id);}}><Icon/></Button>)}
   <fieldset className="nb-ink-colors"><legend className="sr-only">{uiText("笔迹颜色")}</legend>{colors.map(([label,hex])=><button key={hex} type="button" className={cn('nb-color',color===hex&&'is-selected')} style={{'--ink-color':hex} as React.CSSProperties} aria-label={uiText(label)} aria-pressed={color===hex} onClick={()=>setColor(hex)}/>)}</fieldset>
   <select aria-label={uiText("笔迹粗细")} value={size} onChange={e=>setSize(Number(e.target.value))}><option value={0}>{uiText("细")}</option><option value={1}>{uiText("中")}</option><option value={2}>{uiText("粗")}</option></select>
   <Button variant="ghost" size="icon" aria-label={uiText("撤销笔迹")} disabled={!history.current.canUndo} onClick={()=>{const op=history.current.undo();if(op)void visibility(op.ids,op.visible,false);}}><Undo2/></Button>
   <Button variant="ghost" size="icon" aria-label={uiText("重做笔迹")} disabled={!history.current.canRedo} onClick={()=>{const op=history.current.redo();if(op)void visibility(op.ids,op.visible,false);}}><Redo2/></Button>
   <Button variant="ghost" size="icon" aria-label={uiText("导出手写 SVG")} onClick={()=>downloadFile('手写笔记.svg',inkSvg(strokes),'image/svg+xml')}><Download/></Button>
  </div>
  <div ref={surface} className={cn('nb-ink-paper',tool!=='browse'&&'is-writing')} role="img" aria-label={uiText("手写笔记纸面")} style={{aspectRatio:`640 / ${INK_HEIGHT}`}}
   onPointerDown={e=>{if(tool==='browse'||!state.ready||e.button!==0||activePointer.current!==undefined)return;e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);activePointer.current=e.pointerId;const [x,y,p]=point(e);if(tool==='eraser')erase(x,y);else{draftRef.current={id:crypto.randomUUID(),tool,color,width:(tool==='pen'?[2,4,7]:[14,22,32])[size],points:[x,y],...(e.pointerType==='pen'?{pressures:[p]}:{})};setDraft(draftRef.current);}}}
   onPointerMove={e=>{if(activePointer.current!==e.pointerId)return;const coalesced=e.nativeEvent.getCoalescedEvents?.();const events=coalesced?.length?coalesced:[e.nativeEvent];for(const event of events){const [x,y,p]=point(event);if(tool==='eraser'){erase(x,y);continue;}const s=draftRef.current;if(!s)continue;if(s.points.length>=20000){finish();setError('这一笔已保存，请继续落笔。');break;}draftRef.current={...s,points:[...s.points,x,y],...(s.pressures?{pressures:[...s.pressures,p]}:{})};}setDraft(draftRef.current);}}
   onPointerUp={e=>{if(activePointer.current===e.pointerId){finish();e.currentTarget.releasePointerCapture(e.pointerId);}}}
   onPointerCancel={()=>finish()} onLostPointerCapture={()=>{if(activePointer.current!==undefined)finish();}}>
   {width>0&&<Canvas strokes={draft?[...strokes,draft]:strokes} width={width}/>}
   {!strokes.length&&!draft&&<span className="nb-ink-hint">{tool==='browse'?uiText("点击画笔，写下公式或画个示意图"):uiText("在这里留下你的想法")}</span>}
  </div>
  <p className="nb-save-status" role="status">{error?uiText.error(error):uiText(({loading:'正在读取笔迹',synced:'笔迹已同步',saving:'笔迹已保存在此设备，正在同步',offline:'离线笔迹已保存在此设备',failed:'笔迹已保留，请稍后重试同步','identity-changed':'账号已变化，请回到原账号同步笔迹'}[state.status]))}</p>
 </div>;
}
