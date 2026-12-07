'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useState} from 'react';
import {timeLabel,type TranscriptSlice} from './progressive-model';
import {cleanAsrText,classroomTranscriptText} from '@/features/audio/asr-text';

/** This preview is deliberately separate from source citations and the editable document. */
export function TranscriptPreview({slices=[],classroom=false}:{slices?:TranscriptSlice[];classroom?:boolean}){
 const uiText = useUiText();

 const slice=slices.at(-1),text=(classroom?classroomTranscriptText:cleanAsrText)(slice?.text??'',true);if(!slice||!text)return null;
 return <div className="course-transcript-preview" role="region" aria-label={uiText("转写预览")} aria-busy="true"><span>{uiText("正在转写 ·")}{timeLabel(slice.startMs)}</span><p>{text.length>600?'…':''}{text.slice(-600)}</p></div>;
}

/** Shared display subscription; hidden pages disconnect and reconnect without creating work. */
export function useTranscriptPreviews(workspaceId?:string,sessionId?:string){
 const [previews,setPreviews]=useState<TranscriptSlice[]>([]);
 useEffect(()=>{
  setPreviews([]);if(!workspaceId||!sessionId)return;
  let alive=true,events:EventSource|undefined,terminal=false;
  const observe=()=>{
   events?.close();events=undefined;if(document.hidden||terminal||typeof EventSource==='undefined')return;
   events=new EventSource(`/api/v1/workspaces/${workspaceId}/course/sessions/${sessionId}/transcript-events`);
   events.addEventListener('snapshot',event=>{if(!alive)return;try{const view=JSON.parse((event as MessageEvent).data);setPreviews(view.transcriptPreviews??[]);terminal=!['active','finishing'].includes(view.state);if(terminal)events?.close();}catch{setPreviews([]);}});
   events.addEventListener('unavailable',()=>{if(alive)setPreviews([]);});events.onerror=()=>{if(alive)setPreviews([]);};
  };
  observe();document.addEventListener('visibilitychange',observe);
  return()=>{alive=false;events?.close();document.removeEventListener('visibilitychange',observe);};
 },[workspaceId,sessionId]);
 return previews;
}
export function LiveTranscriptPreview({workspaceId,sessionId}:{workspaceId:string;sessionId:string}){
 return <TranscriptPreview slices={useTranscriptPreviews(workspaceId,sessionId)}/>;
}
