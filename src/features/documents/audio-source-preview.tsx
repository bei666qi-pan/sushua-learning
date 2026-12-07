'use client';
import {useUiText} from '@/i18n/text';

import React,{useState} from 'react';
import {ReadingAudioPlayer} from '@/components/ui/reading-audio-player';

export function AudioSourcePreview({sourceUrl,range,quote}:{sourceUrl:string;range:[number,number];quote:string}){
 const uiText = useUiText();

 const [failed,setFailed]=useState(false);
 const start=range[0]/1000,end=range[1]/1000;
 const url=`${sourceUrl.split('#')[0]}#t=${start},${end}`;
 return <section aria-label={uiText("录音来源回听")} className="rounded-xl border border-line bg-paper p-4">
  <h3 className="font-medium text-pine">{uiText("录音片段 ·")}{start.toFixed(1)}–{end.toFixed(1)} {uiText("秒")}</h3>
  <p className="my-3 text-sm leading-relaxed text-ink-soft">{quote||uiText("此片段暂无转写文字。")}</p>
  <ReadingAudioPlayer key={url} src={url} controls preload="metadata" aria-label={uiText("播放来源录音片段")} className="w-full" onLoadedMetadata={event=>{event.currentTarget.currentTime=start;}} onTimeUpdate={event=>{if(event.currentTarget.currentTime>=end)event.currentTarget.pause();}} onError={()=>setFailed(true)}/>
  {failed&&<p role="alert" className="mt-2 text-sm text-ink-soft">{uiText("录音暂时无法播放，请重新选择内容块刷新链接，或打开原件。")}</p>}
  <p className="mt-3 text-xs text-ink-soft">{uiText("转写可能有误，请对照原始录音核对。")}</p>
  <a href={url} target="_blank" rel="noreferrer" className="mt-2 inline-flex min-h-10 items-center text-sm text-pine underline">{uiText("打开录音原件")}</a>
 </section>;
}
