'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useState} from 'react';
import {Gamepad2,Grid2X2} from 'lucide-react';
import {Tabs,TabsContent,TabsList,TabsTrigger} from '@/components/ui/tabs';
import {Waiting2048} from './waiting-2048';
const SELECTION_KEY='sushua:waiting-game:v1';
type GameId='runner'|'2048';
export function WaitingGames({active,onStart,onReveal,disclosure,regionId,children}:{active:boolean;onStart?:()=>void;onReveal:()=>void;disclosure:React.ReactNode;regionId:string;children:(active:boolean)=>React.ReactNode}){
 const uiText = useUiText();

 const [selected,setSelected]=useState<GameId>('2048');
 useEffect(()=>{try{const saved=localStorage.getItem(SELECTION_KEY);if(saved==='runner'||saved==='2048')setSelected(saved);}catch{}},[]);
 function select(value:string){
  if(value!=='runner'&&value!=='2048')return;
  onReveal();
  setSelected(value);
  try{localStorage.setItem(SELECTION_KEY,value);}catch{}
 }
 return <Tabs value={selected} onValueChange={select} className="waiting-games" data-expanded={active}>
  <div className="waiting-games-toolbar"><TabsList aria-label={uiText("切换小游戏")} className="waiting-games-switch"><TabsTrigger className="waiting-games-tab" value="2048" onClick={onReveal}><Grid2X2 aria-hidden="true"/>2048</TabsTrigger><TabsTrigger className="waiting-games-tab" value="runner" onClick={onReveal}><Gamepad2 aria-hidden="true"/>{uiText("小团子跑酷")}</TabsTrigger></TabsList>{disclosure}</div>
  <div id={regionId} className="waiting-games-content" hidden={!active}>
   <TabsContent value="runner" forceMount hidden={selected!=='runner'} className="waiting-games-panel">{children(active&&selected==='runner')}</TabsContent>
   <TabsContent value="2048" forceMount hidden={selected!=='2048'} className="waiting-games-panel"><Waiting2048 active={active&&selected==='2048'} onStart={onStart}/></TabsContent>
  </div>
 </Tabs>;
}
