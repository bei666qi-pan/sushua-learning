'use client';
import {useUiText} from '@/i18n/text';

import {AiActivity} from '@/components/ui/ai-activity';
import React,{useEffect,useState} from 'react';
import {Tabs,TabsList,TabsTrigger} from '@/components/ui/tabs';
import {Button} from '@/components/ui/button';
import {courseRequest} from './client';
import {timeLabel} from './progressive-model';
import type {LiveSummary} from './live-summary-model';
export function ClassroomLiveNotes({workspaceId,sessionId,transcript,recap=false}:{workspaceId:string;sessionId:string;transcript?:React.ReactNode;recap?:boolean}){
 const uiText = useUiText();

 const [mode,setMode]=useState(transcript?'transcript':'summary'),[items,setItems]=useState<LiveSummary[]>([]),[error,setError]=useState('');
 useEffect(()=>{let alive=true,running=false;const load=async()=>{if(running||document.hidden)return;running=true;try{const result=await courseRequest<{items:LiveSummary[]}>(workspaceId,`sessions/${sessionId}/summaries`);if(alive){setItems(result.items);setError('');}}catch{if(alive)setError('要点暂时无法读取，录音与已保存的内容不受影响。');}finally{running=false;}};void load();const timer=setInterval(()=>void load(),3000);return()=>{alive=false;clearInterval(timer);};},[workspaceId,sessionId]);
 async function retry(){try{await courseRequest(workspaceId,`sessions/${sessionId}/summaries`,{});setError('');}catch{setError('暂时无法继续整理，请稍后重试。');}}
 if(recap&&!error&&items.every(item=>item.state==='complete'&&!item.result&&!item.error))return null;
 return <section className="classroom-live-notes" aria-label={recap?uiText("课堂要点"):uiText("课堂实时记录")}>
  {!recap&&<Tabs value={mode} onValueChange={setMode}><TabsList className="classroom-record-tabs" data-mode={mode} data-single={!transcript} aria-label={uiText("课堂记录视图")}>{transcript&&<TabsTrigger value="transcript">{uiText("转写")}</TabsTrigger>}<TabsTrigger value="summary">{uiText("要点")}</TabsTrigger></TabsList></Tabs>}
  {mode==='transcript'?transcript:<div className="classroom-summary-list">
   {items.filter(item=>item.result).map(item=><article key={item.id} className="classroom-summary">
    <header><h3>{item.result!.title}</h3><time>{timeLabel(item.startMs)}–{timeLabel(item.endMs)}</time></header>
    <ul>{item.result!.points.map((point,index)=><li key={index}><span data-classroom-source="summary" data-source-id={item.id} data-source-index={index}>{point.text}</span></li>)}</ul>
    {item.error&&<p className="classroom-summary-notice" role="status">{uiText.error(item.error)}</p>}
   </article>)}
   {items.filter(item=>!item.result&&item.error&&item.state==='complete').map(item=><p className="classroom-summary-notice" role="status" key={item.id}>{uiText.error(item.error!)}</p>)}
   {items.some(item=>item.state==='queued')&&<AiActivity label={uiText("正在整理这一段的要点…")}/>}
   {!recap&&!items.some(item=>item.result)&&!items.some(item=>item.state==='queued')&&!error&&<p className="classroom-summary-empty">{items.length?uiText("这一段暂没有可整理的原话，可以课后回听。"):uiText("积累一段课堂内容后，要点会陆续出现在这里。")}</p>}
   {(error||items.some(item=>item.state==='failed'))&&<p className="classroom-summary-notice" role="status">{error||uiText("部分要点尚未整理，已完成的内容仍保留。")}<Button variant="ghost" onClick={()=>void retry()}>{uiText("重试")}</Button></p>}
  </div>}
 </section>;
}
