'use client';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {RotateCcw} from 'lucide-react';
import {continue2048,create2048,move2048,type Direction,type Game2048,type Tile} from './game-2048-model';
import {load2048,save2048} from './game-2048-storage';
type View={game:Game2048;best:number;available:boolean;turn:number;gain:number;round:number};
const directions:Record<string,Direction>={ArrowUp:'up',ArrowRight:'right',ArrowDown:'down',ArrowLeft:'left'};
export function Waiting2048({active,onStart}:{active:boolean;onStart?:()=>void}){
 const uiText = useUiText();

 const [view,setView]=useState<View|null>(null),[confirmRestart,setConfirmRestart]=useState(false);
 const current=useRef<View|null>(null),board=useRef<HTMLDivElement>(null),started=useRef(false);
 const restartButton=useRef<HTMLButtonElement>(null),cancelButton=useRef<HTMLButtonElement>(null);
 const gesture=useRef<{id:number;x:number;y:number;moved:boolean}|null>(null);
 const clearGesture=useCallback(()=>{const id=gesture.current?.id;gesture.current=null;if(id!==undefined&&board.current?.hasPointerCapture?.(id))board.current.releasePointerCapture(id);},[]);
 useEffect(()=>{const loaded={...load2048(),turn:0,gain:0,round:0};current.current=loaded;setView(loaded);},[]);
 useEffect(()=>{if(confirmRestart)cancelButton.current?.focus({preventScroll:true});},[confirmRestart]);
 useEffect(()=>{
  if(!active){
   clearGesture();setConfirmRestart(false);
   if(current.current){
    const previous=current.current,next={...previous,gain:0,game:{...previous.game,ghosts:[],tiles:previous.game.tiles.map(({id,x,y,value})=>({id,x,y,value,from:{x,y}}))}};
    current.current=next;setView(next);
   }
  }
 },[active,clearGesture]);
 useEffect(()=>{
  const hidden=()=>{if(document.visibilityState==='hidden')clearGesture();};
  window.addEventListener('blur',clearGesture);window.addEventListener('pagehide',clearGesture);window.addEventListener('sushua:overlay-open',clearGesture);document.addEventListener('visibilitychange',hidden);
  return()=>{clearGesture();window.removeEventListener('blur',clearGesture);window.removeEventListener('pagehide',clearGesture);window.removeEventListener('sushua:overlay-open',clearGesture);document.removeEventListener('visibilitychange',hidden);};
 },[clearGesture]);
 function commit(game:Game2048,newRound=false){
  const saved=save2048(game,current.current?.best??0);
  const next={game,...saved,turn:(current.current?.turn??0)+1,gain:Math.max(0,game.score-(current.current?.game.score??0)),round:(current.current?.round??0)+(newRound?1:0)};current.current=next;setView(next);
 }
 function move(direction:Direction){
  if(!active||confirmRestart||!current.current||document.visibilityState==='hidden')return;
  const game=current.current.game,next=move2048(game,direction);if(next===game)return;
  commit(next);if(!started.current){started.current=true;onStart?.();}
 }
 useEffect(()=>{
  if(!active||confirmRestart)return;
  const onKeyDown=(event:KeyboardEvent)=>{
   const direction=directions[event.key],target=event.target;
   if(!direction||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.isComposing)return;
   if(target instanceof Element&&target!==board.current&&target.closest('input, textarea, select, button, a, [contenteditable]:not([contenteditable="false"]), [role=dialog], [role=menu], [role=tab], [role=slider], [role=textbox]'))return;
   if(document.querySelector('[role=dialog], [aria-modal="true"]'))return;
   const rect=board.current?.getBoundingClientRect();
   if(!rect||rect.bottom<=0||rect.top>=window.innerHeight||rect.right<=0||rect.left>=window.innerWidth)return;
   if(!current.current||current.current.game.over||(current.current.game.won&&!current.current.game.keepPlaying))return;
   event.preventDefault();move(direction);
  };
  window.addEventListener('keydown',onKeyDown);return()=>window.removeEventListener('keydown',onKeyDown);
 });
 function restart(){clearGesture();started.current=false;commit(create2048(),true);setConfirmRestart(false);board.current?.focus({preventScroll:true});}
 function cancelRestart(){setConfirmRestart(false);restartButton.current?.focus({preventScroll:true});}
 function swipe(event:React.PointerEvent){
  const start=gesture.current;if(!start||start.id!==event.pointerId||start.moved)return;
  const dx=event.clientX-start.x,dy=event.clientY-start.y;if(Math.max(Math.abs(dx),Math.abs(dy))<24)return;
  start.moved=true;move(Math.abs(dx)>Math.abs(dy)?dx>0?'right':'left':dy>0?'down':'up');
 }
 function renderTile(tile:Tile,ghost=false){
  const level=Math.min(11,Math.log2(tile.value));
  const style={'--x':tile.x,'--y':tile.y,'--tile-tint':`${8+level*7}%`,'--tile-depth':`${Math.min(36,(level-6)*7)}%`,'--digits':String(tile.value).length} as React.CSSProperties;
  return <div key={`${view?.round}:${tile.id}`} className="waiting-2048-tile" style={style} data-tile-id={tile.id} data-motion={ghost?'ghost':tile.merged?'merge':tile.from?'move':'new'} data-dark={level>=6} aria-hidden="true"><span>{tile.value}</span></div>;
 }
 const game=view?.game,terminated=!!game&&(game.over||(game.won&&!game.keepPlaying));
 return <section className="waiting-2048" aria-label={uiText("2048 小游戏")} onKeyDown={event=>{if(event.key==='Escape'&&confirmRestart){event.preventDefault();cancelRestart();}}}>
  <header className="waiting-2048-heading"><div className="waiting-2048-scores"><div><span>{uiText("本局")}</span><strong>{game?.score??0}</strong>{!!view?.gain&&<span key={view.turn} className="waiting-2048-gain" aria-hidden="true">+{view.gain}</span>}</div><div><span>{uiText("最高")}</span><strong>{view?.best??0}</strong></div></div><Button ref={restartButton} type="button" variant="ghost" size="icon" aria-label={uiText("重新开始")} disabled={!view} onClick={()=>{clearGesture();setConfirmRestart(true);}}><RotateCcw/></Button></header>
  <div ref={board} className="waiting-2048-board" tabIndex={active?0:-1} role="group" aria-label={uiText("2048 棋盘，使用方向键或滑动移动方块")}
   onPointerDown={event=>{if(!active||confirmRestart||terminated||event.button!==0)return;if(gesture.current){clearGesture();return;}event.currentTarget.focus({preventScroll:true});gesture.current={id:event.pointerId,x:event.clientX,y:event.clientY,moved:false};event.currentTarget.setPointerCapture?.(event.pointerId);}}
   onPointerMove={swipe} onPointerUp={event=>{if(gesture.current?.id!==event.pointerId)return;swipe(event);clearGesture();}}
   onPointerCancel={clearGesture} onLostPointerCapture={clearGesture} onContextMenu={event=>event.preventDefault()}>
   <div className="waiting-2048-cells" aria-hidden="true">{Array.from({length:16},(_,i)=><span key={i}/>)}</div>
   <div className="waiting-2048-tiles">{game&&[...game.ghosts,...game.tiles].map(tile=>renderTile(tile,game.ghosts.includes(tile)))}</div>
   <span className="sr-only">{Array.from({length:4},(_,y)=>uiText('第 {v0} 行：{v1}',{v0:y+1,v1:Array.from({length:4},(_,x)=>game?.tiles.find(t=>t.x===x&&t.y===y)?.value??uiText('空')).join(', ')})).join('; ')}</span>
   {confirmRestart?<div className="waiting-2048-overlay"><div className="waiting-2048-confirm" role="group" aria-label={uiText("重新开始确认")}><strong>{uiText("重新开始这一局？")}</strong><div><Button ref={cancelButton} type="button" variant="outline" onClick={cancelRestart}>{uiText("取消")}</Button><Button type="button" onClick={restart}>{uiText("重新开始")}</Button></div></div></div>:terminated&&<div className="waiting-2048-overlay"><div className="waiting-2048-result"><strong>{game.won&&!game.keepPlaying?uiText("达到 2048！"):uiText("本局结束")}</strong>{game.won&&!game.keepPlaying&&!game.over&&<Button type="button" onClick={()=>{commit(continue2048(game));board.current?.focus({preventScroll:true});}}>{uiText("继续挑战")}</Button>}<Button type="button" variant="outline" onClick={restart}>{uiText("再来一局")}</Button></div></div>}
  </div>
  <div className="waiting-2048-footer"><span className="waiting-2048-key-hint">{uiText("方向键移动")}</span><span className="waiting-2048-touch-hint">{uiText("滑动合并")}</span><details><summary>{uiText("规则")}</summary><p>{uiText("相同数字相遇会合并，合成 2048 后可继续挑战。")}</p></details></div>
  <span className="sr-only" role="status">{terminated?(game?.won&&!game.keepPlaying?uiText("达到 2048"):uiText("本局结束")):''}</span>
  {view&&!view.available&&<p className="waiting-2048-notice" role="status">{uiText("本机无法保存，刷新后进度会丢失。")}</p>}
 </section>;
}
