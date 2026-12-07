'use client';
import {useUiText} from '@/i18n/text';

import {AiActivity} from '@/components/ui/ai-activity';
import {ChevronDown} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {QueueNotice} from '@/components/study/queue-notice';
import type {QueueStatus} from '../capacity/queue-status';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {WaitingGames} from './waiting-games';

const GAME_HEIGHT=224;
const GROUND_Y=206;
const DINO_HEIGHT=47;
const HIGH_SCORE_KEY='sushua:waiting-runner:high-score:v1';
type GamePhase='idle'|'running'|'paused'|'crashed';
type RunnerStorage=Pick<Storage,'getItem'>;
type RunnerArt={run:HTMLImageElement|null;jump:HTMLImageElement|null;duck:HTMLImageElement|null};
type ObstacleVariant='question'|'flashcards'|'book'|'formula'|'document'|'notes';

export type RunnerModel={
 width:number;dinoX:number;dinoY:number;velocity:number;jumpBufferMs:number;obstacleX:number;obstacleKind:'cactus'|'bird';obstacleVariant:ObstacleVariant;obstacleIndex:number;randomSeed:number;score:number;crashed:boolean;
};

export function createRunnerModel(width=600,randomSeed=0x2f765d):RunnerModel{
 return {width,dinoX:46,dinoY:GROUND_Y-DINO_HEIGHT,velocity:0,jumpBufferMs:0,obstacleX:width+150,obstacleKind:'cactus',obstacleVariant:'question',obstacleIndex:0,randomSeed:randomSeed>>>0,score:0,crashed:false};
}

export function restartRunner(model:RunnerModel,randomSeed=Date.now()):RunnerModel{
 return createRunnerModel(model.width,randomSeed);
}

export function jumpRunner(model:RunnerModel):RunnerModel{
 if(model.crashed)return model;
 if(model.dinoY<GROUND_Y-DINO_HEIGHT-1)return {...model,jumpBufferMs:140};
 return {...model,velocity:-720,jumpBufferMs:0};
}

function advanceRunnerStep(model:RunnerModel,elapsed:number,ducking=false):RunnerModel{
 if(model.crashed)return model;
 const delta=elapsed/1000;
 let velocity=model.velocity+2100*delta;
 let dinoY=model.dinoY+velocity*delta;
 let jumpBufferMs=Math.max(0,model.jumpBufferMs-elapsed);
 if(dinoY>=GROUND_Y-DINO_HEIGHT){dinoY=GROUND_Y-DINO_HEIGHT;if(jumpBufferMs>0){velocity=-720;jumpBufferMs=0;}else velocity=0;}
 const score=model.score+elapsed/100;
 let obstacleX=model.obstacleX-(360+Math.min(score,500)*.36)*delta,obstacleKind=model.obstacleKind,obstacleVariant=model.obstacleVariant,obstacleIndex=model.obstacleIndex,randomSeed=model.randomSeed;
 if(obstacleX<-20){
  randomSeed=(Math.imul(randomSeed,1664525)+1013904223)>>>0;
  const randomUnit=randomSeed/4294967296;
  obstacleIndex+=1;obstacleX=model.width+80+Math.round(randomUnit*180);
  const order:ObstacleVariant[]=['question','flashcards','book','formula','document','notes'];
  let variantIndex=(obstacleIndex+Math.floor(randomUnit*order.length))%order.length;
  if(order[variantIndex]===obstacleVariant)variantIndex=(variantIndex+1)%order.length;
  obstacleVariant=order[variantIndex];
  if(score<25&&(obstacleVariant==='document'||obstacleVariant==='notes'))obstacleVariant=order[obstacleIndex%4];
  obstacleKind=obstacleVariant==='document'||obstacleVariant==='notes'?'bird':'cactus';
 }
 const dinoLeft=model.dinoX+6,dinoRight=model.dinoX+(ducking?54:38),dinoTop=ducking?GROUND_Y-23:dinoY+5,dinoBottom=ducking?GROUND_Y:dinoY+44;
 const obstacleLeft=obstacleX+2,obstacleRight=obstacleX+(obstacleKind==='bird'?43:15),obstacleTop=obstacleKind==='bird'?GROUND_Y-56:GROUND_Y-34,obstacleBottom=obstacleKind==='bird'?GROUND_Y-32:GROUND_Y;
 const hit=obstacleRight>dinoLeft&&obstacleLeft<dinoRight&&obstacleTop<dinoBottom&&obstacleBottom>dinoTop;
 return {...model,dinoY,velocity,jumpBufferMs,obstacleX,obstacleKind,obstacleVariant,obstacleIndex,randomSeed,score,crashed:hit};
}

export function advanceRunner(model:RunnerModel,elapsed:number,ducking=false):RunnerModel{
 const duration=Math.min(250,Math.max(0,elapsed));
 if(duration===0)return advanceRunnerStep(model,0,ducking);
 const steps=Math.ceil(duration/20),stepDuration=duration/steps;
 let next=model;
 for(let step=0;step<steps&&!next.crashed;step++)next=advanceRunnerStep(next,stepDuration,ducking);
 return next;
}

export function readRunnerHighScore(storage?:RunnerStorage){
 try{const source=storage??(typeof localStorage==='undefined'?undefined:localStorage);const value=Number(source?.getItem(HIGH_SCORE_KEY)??0);return Number.isFinite(value)&&value>0?Math.floor(value):0;}catch{return 0;}
}

function saveRunnerHighScore(score:number){
 const rounded=Math.floor(score);
 try{if(rounded>readRunnerHighScore())localStorage.setItem(HIGH_SCORE_KEY,String(rounded));}catch{}
 return rounded;
}

function drawRunner(canvas:HTMLCanvasElement,model:RunnerModel,image:HTMLImageElement|null,art:RunnerArt,phase:GamePhase,ducking:boolean,time:number,landing=false){
 if(canvas.ownerDocument.defaultView?.navigator.userAgent.includes('jsdom'))return;
 const context=canvas.getContext('2d');if(!context)return;
 context.clearRect(0,0,model.width,GAME_HEIGHT);
 context.imageSmoothingEnabled=false;
 if(image?.complete&&image.naturalWidth){
  context.globalAlpha=.28;context.drawImage(image,86,2,46,14,390-(model.score%480),32,46,14);context.globalAlpha=1;
  for(let x=0;x<model.width;x+=600)context.drawImage(image,2,54,600,12,x,GROUND_Y-1,600,12);
  const airborne=model.dinoY<GROUND_Y-DINO_HEIGHT-1;
  const mascot=ducking?art.duck:airborne?art.jump:art.run;
  if(mascot?.complete&&mascot.naturalWidth){
   context.save();
   if(phase==='crashed'){
    context.translate(model.dinoX+26,GROUND_Y-23);context.rotate(Math.PI/8);context.globalAlpha=.82;
    context.drawImage(art.run??mascot,-35,-35,70,70);
   }else if(ducking){
    context.drawImage(mascot,model.dinoX-8,GROUND_Y-52,78,52);
   }else if(airborne){
    const lift=Math.min(1,Math.abs(model.velocity)/720),stretch=1+lift*.08;
    context.translate(model.dinoX+27,model.dinoY+25);context.rotate(-.06*lift);context.scale(1/stretch,stretch);
    context.drawImage(mascot,-36,-36,72,72);
   }else{
    const step=phase==='running'?Math.floor(time/105)%2:0,bob=step?1:0,squash=landing?.1:0;
    context.translate(model.dinoX+27,GROUND_Y-26+bob);context.scale(1+squash,1-squash);
    context.rotate(phase==='running'?(step?-.035:.025):0);context.drawImage(mascot,-35,-35,70,70);
   }
   context.restore();
  }
  else{const frame=phase==='crashed'?220:ducking?264+(Math.floor(time/120)%2)*59:phase==='running'?88+(Math.floor(time/90)%2)*44:44;if(ducking&&phase!=='crashed')context.drawImage(image,848+frame,2,59,25,model.dinoX,GROUND_Y-25,59,25);else context.drawImage(image,848+frame,2,44,47,model.dinoX,model.dinoY,44,47);}
  context.strokeStyle='#397864';context.fillStyle='#e7f4ee';context.lineWidth=2;
  const x=model.obstacleX;
  if(model.obstacleVariant==='document'||model.obstacleVariant==='notes'){
   const y=GROUND_Y-57,offset=model.obstacleVariant==='notes'?4:0;
   if(offset){context.fillRect(x,y+5,38,22);context.strokeRect(x,y+5,38,22);}
   context.fillStyle='#fff';context.fillRect(x+offset,y,38,24);context.strokeRect(x+offset,y,38,24);context.beginPath();context.moveTo(x+offset+27,y);context.lineTo(x+offset+38,y+9);context.lineTo(x+offset+27,y+9);context.closePath();context.stroke();context.fillStyle='#397864';context.fillRect(x+offset+7,y+9,12,2);context.fillRect(x+offset+7,y+15,20,2);
  }else if(model.obstacleVariant==='book'){
   const y=GROUND_Y-27;context.fillStyle='#fff';context.beginPath();context.moveTo(x,y+2);context.quadraticCurveTo(x+7,y-1,x+12,y+3);context.lineTo(x+12,y+27);context.quadraticCurveTo(x+6,y+22,x,y+25);context.closePath();context.moveTo(x+12,y+3);context.quadraticCurveTo(x+18,y-1,x+24,y+2);context.lineTo(x+24,y+25);context.quadraticCurveTo(x+18,y+22,x+12,y+27);context.closePath();context.fill();context.stroke();context.beginPath();context.moveTo(x+12,y+3);context.lineTo(x+12,y+27);context.stroke();
  }else if(model.obstacleVariant==='formula'){
   const y=GROUND_Y-29;context.fillStyle='#fff';context.fillRect(x,y,24,29);context.strokeRect(x,y,24,29);context.fillStyle='#397864';context.font='600 10px ui-monospace';context.fillText('fx',x+6,y+18);
  }else{
   const y=GROUND_Y-34;if(model.obstacleVariant==='flashcards'){context.fillRect(x+4,y+5,20,29);context.strokeRect(x+4,y+5,20,29);}context.fillStyle='#fff';context.fillRect(x,y,20,29);context.strokeRect(x,y,20,29);context.fillStyle='#397864';context.font=model.obstacleVariant==='question'?'600 16px ui-monospace':'600 9px ui-monospace';context.fillText(model.obstacleVariant==='question'?'?':'A',x+(model.obstacleVariant==='question'?5:7),y+(model.obstacleVariant==='question'?20:18));
  }
 }else{
  context.fillStyle='#425b52';context.fillRect(0,GROUND_Y,model.width,2);
  context.fillRect(model.dinoX+7,model.dinoY+6,27,35);context.fillRect(model.dinoX+26,model.dinoY,16,17);context.clearRect(model.dinoX+36,model.dinoY+5,3,3);
  if(model.obstacleKind==='bird'){context.fillRect(model.obstacleX,GROUND_Y-54,42,16);context.fillRect(model.obstacleX+35,GROUND_Y-60,8,8);}
  else{context.fillRect(model.obstacleX+6,GROUND_Y-35,6,35);context.fillRect(model.obstacleX,GROUND_Y-25,5,15);context.fillRect(model.obstacleX+12,GROUND_Y-19,5,12);}
 }
}

type RunnerControl={pause:()=>void};
type WaitingRunnerProps={skeleton?:boolean;primaryLabel?:string;playLabel?:string;statusContent?:(elapsedLabel:string)=>React.ReactNode;footer?:React.ReactNode;onStart?:()=>void;onExpand?:()=>void;filename:string;message:string;state:'processing'|'complete'|'partial'|'failed';readyCount:number;learnHref?:string;onRetry?:()=>void;retryLabel?:string;onChooseAnother?:()=>void;canLeave?:boolean;queued?:boolean;queue?:QueueStatus;fileSaved?:boolean;stale?:boolean;onCancelWait?:()=>void};
export function WaitingRunner({filename,message,state,readyCount,learnHref,onRetry,retryLabel='重新连接',onChooseAnother,canLeave=true,queued=false,queue,fileSaved=false,stale=false,onCancelWait,statusContent,footer,onStart,onExpand,primaryLabel,skeleton=true}:WaitingRunnerProps){
 const uiText = useUiText();

 const [expanded,setExpanded]=useState(true),[elapsed,setElapsed]=useState(0);
 const gameId=React.useId(),control=useRef<RunnerControl>(null),initialExpand=useRef(onExpand);
 useEffect(()=>{initialExpand.current?.();},[]);
 useEffect(()=>{if(state!=='processing')return;const started=Date.now(),timer=setInterval(()=>setElapsed(Math.floor((Date.now()-started)/1000)),1000);return()=>clearInterval(timer);},[state]);
 const elapsedLabel=elapsed<60?uiText('已等待 {v0} 秒',{v0:elapsed}):uiText('已等待 {v0} 分 {v1} 秒',{v0:Math.floor(elapsed/60),v1:elapsed%60});
 const waiting=state==='processing'&&readyCount===0;
 const leave=()=>{control.current?.pause();setExpanded(false);};
 return <section className="waiting-runner-shell" data-preparation-state={state} data-ready-count={readyCount} data-queued={queued&&state==='processing'} aria-label={uiText("资料准备与等待游戏")}>
  {statusContent?statusContent(elapsedLabel):<header className="waiting-runner-status"><div>{filename&&<p className="waiting-runner-file">{filename}</p>}{queued&&state==='processing'?<QueueNotice embedded saved={canLeave} fileSaved={fileSaved} queue={queue} stale={stale} elapsedLabel={elapsedLabel} readyCount={readyCount} learnHref={learnHref} onPractice={leave} onCancel={!canLeave?onCancelWait:undefined}/>:<AiActivity variant={waiting?'content':'inline'} state={state==='failed'?'failed':stale?'reconnecting':state==='processing'?'running':'complete'} label={message} detail={waiting?(canLeave?'进度会自动保存，可稍后回来':'请保持页面打开，资料尚未交由后台'):undefined} facts={waiting?<span aria-hidden="true">{elapsedLabel}</span>:undefined} skeleton={skeleton&&waiting&&!stale}/>}</div>{!queued&&learnHref&&<a className="study-button waiting-runner-primary" href={learnHref} onClick={leave}>{primaryLabel??uiText("开始学习")}</a>}{onChooseAnother&&<button type="button" className="study-text-link" onClick={onChooseAnother}>{uiText("换一份资料")}</button>}</header>}
  {state==='failed'&&onRetry&&<div className="waiting-runner-error"><button type="button" className="study-button" onClick={onRetry}>{uiText(retryLabel)}</button></div>}
  <WaitingGames active={expanded} onStart={onStart} regionId={gameId} onReveal={()=>{if(!expanded){onExpand?.();setExpanded(true);}}} disclosure={<Button type="button" variant="ghost" size="icon" className="waiting-runner-disclosure" aria-label={expanded?uiText("收起小游戏"):uiText("展开小游戏")} aria-expanded={expanded} aria-controls={gameId} onClick={()=>{if(!expanded)onExpand?.();setExpanded(value=>!value);}}><ChevronDown aria-hidden="true"/></Button>}>{active=><WaitingRunnerGame active={active} onStart={onStart} control={control}/>}</WaitingGames>
  {footer}
 </section>;
}
function WaitingRunnerGame({active,onStart,control}:{active:boolean;onStart?:()=>void;control:React.Ref<RunnerControl>}){
 const uiText = useUiText();

 const canvasRef=useRef<HTMLCanvasElement>(null),modelRef=useRef(createRunnerModel(600,Date.now())),frameRef=useRef<number|undefined>(undefined),lastTimeRef=useRef(0),duckingRef=useRef(false),imageRef=useRef<HTMLImageElement|null>(null),artRef=useRef<RunnerArt>({run:null,jump:null,duck:null}),scoreRef=useRef(0),wasAirborneRef=useRef(false),landingUntilRef=useRef(0);
 const duckControlRef=useRef<HTMLButtonElement>(null);
 const [ducking,setDucking]=useState(false);
 const releaseDuck=useCallback(()=>{
  duckingRef.current=false;setDucking(false);
  const control=duckControlRef.current,pointer=control?.dataset.pointer;
  if(control&&pointer!==undefined&&control.hasPointerCapture?.(Number(pointer)))control.releasePointerCapture(Number(pointer));
  if(control)delete control.dataset.pointer;
 },[]);
 const [phase,setPhase]=useState<GamePhase>('idle'),[score,setScore]=useState(0),[highScore,setHighScore]=useState(0);
 const pause=useCallback(()=>{releaseDuck();setPhase(current=>current==='running'?'paused':current);},[releaseDuck]);
 const paint=useCallback((time=0)=>{const canvas=canvasRef.current;if(canvas)drawRunner(canvas,modelRef.current,imageRef.current,artRef.current,phase,duckingRef.current,time,time<landingUntilRef.current);},[phase]);
 const start=useCallback(()=>{
  if(modelRef.current.crashed)modelRef.current=restartRunner(modelRef.current,Date.now());
  scoreRef.current=Math.floor(modelRef.current.score);setScore(scoreRef.current);setPhase('running');onStart?.();
 },[onStart]);
 const restart=useCallback(()=>{
  modelRef.current=jumpRunner(restartRunner(modelRef.current,Date.now()));
  scoreRef.current=0;duckingRef.current=false;wasAirborneRef.current=false;landingUntilRef.current=0;lastTimeRef.current=performance.now();
  setScore(0);setPhase('running');onStart?.();
 },[onStart]);
 const jump=useCallback(()=>{
  if(phase==='idle'||phase==='crashed'){start();modelRef.current=jumpRunner(modelRef.current);return;}
  if(phase==='running')modelRef.current=jumpRunner(modelRef.current);
 },[phase,start]);
 useEffect(()=>{
  const image=new window.Image(),run=new window.Image(),jumpArt=new window.Image(),duck=new window.Image();image.src='/vendor/t-rex-runner/100-offline-sprite.png';run.src='/game/xiaotuanzi-run.svg';jumpArt.src='/game/xiaotuanzi-jump.svg';duck.src='/game/xiaotuanzi-duck.svg';imageRef.current=image;artRef.current={run,jump:jumpArt,duck};
  const loaded=()=>{const canvas=canvasRef.current;if(canvas)drawRunner(canvas,modelRef.current,image,artRef.current,'idle',false,0);};[image,run,jumpArt,duck].forEach(asset=>{asset.onload=loaded;});
  return()=>{[image,run,jumpArt,duck].forEach(asset=>{asset.onload=null;});imageRef.current=null;artRef.current={run:null,jump:null,duck:null};};
 },[]);
 useEffect(()=>{setHighScore(readRunnerHighScore());},[]);
 useEffect(()=>{paint();},[paint]);
 useEffect(()=>{
  const canvas=canvasRef.current;if(!canvas)return;
  const fit=()=>{const measured=Math.round(canvas.getBoundingClientRect().width);if(!measured)return;const width=Math.max(240,measured),model=modelRef.current;if(width===model.width)return;canvas.width=width;modelRef.current={...model,width,obstacleX:model.obstacleX>model.width?width+model.obstacleX-model.width:model.obstacleX};paint();};
  fit();const observer=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(fit);observer?.observe(canvas);window.addEventListener('resize',fit);
  return()=>{observer?.disconnect();window.removeEventListener('resize',fit);};
 },[paint]);
 useEffect(()=>{
  if(!active||phase!=='running')return;
  lastTimeRef.current=performance.now();
  const tick=(time:number)=>{
   const next=advanceRunner(modelRef.current,time-lastTimeRef.current,duckingRef.current);lastTimeRef.current=time;modelRef.current=next;
   const airborne=next.dinoY<GROUND_Y-DINO_HEIGHT-1;if(wasAirborneRef.current&&!airborne)landingUntilRef.current=time+140;wasAirborneRef.current=airborne;paint(time);
   const rounded=Math.floor(next.score);if(rounded!==scoreRef.current){scoreRef.current=rounded;setScore(rounded);}
   if(next.crashed){const saved=saveRunnerHighScore(next.score);setHighScore(current=>Math.max(current,saved));setPhase('crashed');return;}
   frameRef.current=requestAnimationFrame(tick);
  };
  frameRef.current=requestAnimationFrame(tick);
  return()=>{if(frameRef.current!==undefined)cancelAnimationFrame(frameRef.current);};
 },[active,paint,phase]);
 useEffect(()=>{
  const hidden=()=>{if(document.visibilityState==='hidden')pause();};
  window.addEventListener('sushua:overlay-open',pause);window.addEventListener('blur',pause);window.addEventListener('pagehide',pause);document.addEventListener('visibilitychange',hidden);
  return()=>{window.removeEventListener('sushua:overlay-open',pause);window.removeEventListener('blur',pause);window.removeEventListener('pagehide',pause);document.removeEventListener('visibilitychange',hidden);if(frameRef.current!==undefined)cancelAnimationFrame(frameRef.current);};
 },[pause]);
 useEffect(()=>{
  if(!active)return;
  const isInteractive=(target:EventTarget|null)=>{const element=target as Element|null;return typeof element?.closest==='function'&&Boolean(element.closest('a,button,input,textarea,select,summary,dialog,[contenteditable]:not([contenteditable="false"])'));};
  const keyDown=(event:KeyboardEvent)=>{
   if(event.defaultPrevented||isInteractive(event.target)||!(event.target as Element|null)?.closest?.('.waiting-runner-game'))return;
   if(event.repeat&&(event.key===' '||event.key==='ArrowUp'||event.key==='ArrowDown')){event.preventDefault();return;}
   if(event.key===' '||event.key==='ArrowUp'){event.preventDefault();jump();}
   if(event.key==='ArrowDown'&&phase==='running'){event.preventDefault();duckingRef.current=true;setDucking(true);paint();}
  };
  const keyUp=(event:KeyboardEvent)=>{if(event.key==='ArrowDown'&&duckingRef.current){releaseDuck();paint();}};
  window.addEventListener('keydown',keyDown);window.addEventListener('keyup',keyUp);
  return()=>{window.removeEventListener('keydown',keyDown);window.removeEventListener('keyup',keyUp);};
 },[active,jump,paint,phase,releaseDuck]);
 const pauseAndSave=useCallback(()=>{pause();const saved=saveRunnerHighScore(modelRef.current.score);setHighScore(current=>Math.max(current,saved));},[pause]);
 React.useImperativeHandle(control,()=>({pause:pauseAndSave}),[pauseAndSave]);
 useEffect(()=>{if(!active)pauseAndSave();},[active,pauseAndSave]);
 return <>
  <div className="waiting-runner-play-heading"><div className="waiting-runner-score" aria-label={uiText("本局 {v0} 分，最高 {v1} 分", {v0: String(score),v1: String(highScore)})}>
   <span className="waiting-runner-score-stat"><span className="waiting-runner-score-label">{uiText("本局")}</span><strong className="waiting-runner-score-value">{String(score).padStart(5,'0')}</strong></span>
   <span className="waiting-runner-score-stat"><span className="waiting-runner-score-label">{uiText("最高")}</span><strong className="waiting-runner-score-value">{String(highScore).padStart(5,'0')}</strong></span>
  </div>
  </div>
  <div className="waiting-runner-game" onContextMenu={event=>event.preventDefault()} onPointerDown={event=>{event.currentTarget.focus();if(event.button===0&&!(event.target as Element).closest('button')&&phase!=='paused'){event.preventDefault();jump();}}} data-game-state={phase} role="application" aria-label={uiText("小团子跑酷，按空格跳跃，按向下键蹲下")} tabIndex={0}>
   <canvas ref={canvasRef} width={600} height={GAME_HEIGHT} aria-hidden="true"/>
   {phase==='idle'?<button type="button" className="waiting-runner-start" onPointerDown={event=>{if(event.button===0)jump();}} onClick={event=>{if(event.detail===0)jump();}}>{uiText("开始游戏")}</button>:phase==='crashed'?<div className="waiting-runner-crash" role="status"><p><strong>{uiText("撞到了")}</strong><span>{uiText("本局")}{score} {uiText("分")}</span></p><button type="button" className="waiting-runner-start" onPointerDown={event=>{if(event.button===0)restart();}} onClick={event=>{if(event.detail===0)restart();}}>{uiText("再来一局")}</button></div>:phase==='paused'?<button type="button" className="waiting-runner-start" onPointerDown={event=>{if(event.button===0)setPhase('running');}} onClick={event=>{if(event.detail===0)setPhase('running');}}>{uiText("继续游戏")}</button>:null}
  </div>
  <div className="waiting-runner-controls" onContextMenu={event=>event.preventDefault()}>
   <p className="waiting-runner-keyboard">{uiText("空格跳跃")}<span aria-hidden="true">·</span> {uiText("↓ 蹲下")}</p>
   <p className="waiting-runner-tap">{uiText("轻点游戏画面跳跃")}</p>
   <div className="waiting-runner-touch" aria-label={uiText("触屏游戏操作")}><button ref={duckControlRef} type="button" disabled={phase!=='running'} aria-pressed={ducking} onPointerDown={event=>{if(event.button!==0||phase!=='running')return;event.preventDefault();event.currentTarget.setPointerCapture?.(event.pointerId);event.currentTarget.dataset.pointer=String(event.pointerId);duckingRef.current=true;setDucking(true);paint();}} onPointerUp={()=>{releaseDuck();paint();}} onPointerCancel={()=>{releaseDuck();paint();}} onLostPointerCapture={()=>{releaseDuck();paint();}} onKeyDown={event=>{if(event.key===' '||event.key==='ArrowDown'){event.preventDefault();duckingRef.current=true;setDucking(true);paint();}}} onKeyUp={()=>{releaseDuck();paint();}}>{uiText("按住蹲下")}</button></div>
   {phase==='running'?<button type="button" className="waiting-runner-pause" onClick={pause}>{uiText("暂停")}</button>:phase==='paused'?<button type="button" className="waiting-runner-pause" onClick={()=>setPhase('running')}>{uiText("继续")}</button>:<span/>}
  </div>
 </>;
}
