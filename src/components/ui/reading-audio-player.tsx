'use client';
import {useUiText} from '@/i18n/text';

import React,{useImperativeHandle,useRef,useState} from 'react';
import {Download,Headphones} from 'lucide-react';
import {Button} from './button';
import {cn} from '@/lib/utils';
import {Select,SelectContent,SelectItem,SelectTrigger,SelectValue} from './select';

type Props=React.ComponentPropsWithRef<'audio'>&{'aria-label':string;downloadHref?:string;notice?:React.ReactNode};

const playbackRates=[0.5,0.75,1,1.25,1.5,1.75,2];

/** Native playback stays authoritative; speed and download share the same control row. */
export function ReadingAudioPlayer({className,hidden,downloadHref,notice,controlsList,ref,onRateChange,onLoadedMetadata,...props}:Props){
 const uiText = useUiText();

 const audio=useRef<HTMLAudioElement>(null),[rate,setRate]=useState(1);
 useImperativeHandle(ref,()=>audio.current!);
 const nativeControls=[controlsList,downloadHref?'nodownload':'','noplaybackrate'].filter(Boolean).join(' ');
 return <div className={cn('reading-audio-player',className)} hidden={hidden} data-download={!!downloadHref}>
  <audio controls preload="metadata" controlsList={nativeControls} {...props} ref={audio} onRateChange={event=>{setRate(event.currentTarget.playbackRate);onRateChange?.(event);}} onLoadedMetadata={event=>{event.currentTarget.playbackRate=rate;onLoadedMetadata?.(event);}}/>
  <Select value={String(rate)} onValueChange={value=>{const next=Number(value);if(audio.current)audio.current.playbackRate=next;setRate(next);}}>
   <SelectTrigger className="reading-audio-speed" aria-label={uiText("播放速度")} title={uiText("播放速度")}><SelectValue>{rate}×</SelectValue></SelectTrigger>
   <SelectContent className="reading-audio-speeds" align="end">{playbackRates.map(value=><SelectItem key={value} value={String(value)}>{value}×</SelectItem>)}</SelectContent>
  </Select>
  {downloadHref&&<Button variant="ghost" size="icon" aria-label={uiText("下载录音")} asChild><a href={downloadHref} download><Download/></a></Button>}
  {notice&&<div className="reading-audio-notice">{notice}</div>}
 </div>;
}

export function ReadingAudioToggle({open,pending=false,waiting=false,disabled=false,controls,onClick}:{open:boolean;pending?:boolean;waiting?:boolean;disabled?:boolean;controls?:string;onClick:()=>void}){
 const uiText=useUiText();
 const label=waiting?'录音待同步':pending?'正在读取…':open?'收起录音':'回听录音';
 return <Button className="reading-audio-toggle" variant="outline" title={uiText(label)} aria-label={uiText(label)} disabled={disabled||pending||waiting} aria-expanded={open} aria-controls={controls} onClick={onClick}><Headphones data-icon="inline-start"/><span>{uiText(label)}</span></Button>;
}
