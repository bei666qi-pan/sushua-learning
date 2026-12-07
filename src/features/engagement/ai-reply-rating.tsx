'use client';
import {useUiText} from '@/i18n/text';

import {useRef,useState} from 'react';
import {submitAiSignal} from './signals-client';
import type {RatingInput} from './signals';
function ThumbIcon({variant,active}:{variant:'up'|'down';active:boolean}){
 const common={viewBox:'0 0 24 24',width:17,height:17,fill:active?'currentColor':'none',stroke:'currentColor',strokeWidth:1.9,strokeLinecap:'round' as const,strokeLinejoin:'round' as const,'aria-hidden':true};
 return variant==='up'
  ?<svg {...common}><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>
  :<svg {...common}><path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/></svg>;
}
export function AiReplyRating({surface,targetKey}:{surface:RatingInput['surface'];targetKey:string}){
 const uiText = useUiText();

 const store=`sushua:ai-rating:${surface}:${targetKey}`;
 const remembered=useRef<{id:string;value:''|'up'|'down'}|null>(null);
 if(!remembered.current){
  let id=crypto.randomUUID(),initial:''|'up'|'down'='';
  try{const raw=JSON.parse(localStorage.getItem(store)??'null');if(typeof raw?.id==='string')id=raw.id;if(raw?.value==='up'||raw?.value==='down')initial=raw.value;}catch{}
  remembered.current={id,value:initial};
 }
 const [value,setValue]=useState(remembered.current.value);
 const [status,setStatus]=useState(remembered.current.value?'saved':'');
 async function vote(next:'up'|'down'){
  if(status==='saving')return;
  setValue(next);setStatus('saving');
  try{
   await submitAiSignal({id:remembered.current!.id,kind:'rating',surface,targetKey,value:next});
   localStorage.setItem(store,JSON.stringify({id:remembered.current!.id,value:next}));
   setStatus('saved');
  }catch{setStatus('error');}
 }
 return <div className="ai-reply-rating">
  <button type="button" className="ai-rate-btn" title={uiText("这条回复有用")} aria-label={uiText("这条回复有用")} aria-pressed={value==='up'} disabled={status==='saving'} onClick={()=>void vote('up')}><ThumbIcon variant="up" active={value==='up'}/></button>
  <button type="button" className="ai-rate-btn" title={uiText("这条回复不准")} aria-label={uiText("这条回复不准")} aria-pressed={value==='down'} disabled={status==='saving'} onClick={()=>void vote('down')}><ThumbIcon variant="down" active={value==='down'}/></button>
  {status==='saved'&&<span className="ai-reply-rating-status">{uiText("已记下")}</span>}
  {status==='error'&&<span className="ai-reply-rating-status" role="status">{uiText("没记下，请再点一次")}</span>}
 </div>;
}
