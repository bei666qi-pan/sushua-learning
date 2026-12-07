'use client';
import {useUiText} from '@/i18n/text';
/* eslint-disable @next/next/no-img-element -- Fixed-size local SVG needs no image optimization. */
import React from 'react';
import {cn} from '@/lib/utils';
import {Skeleton} from './skeleton';
import {Spinner} from './spinner';

export type AiActivityState='running'|'queued'|'reconnecting'|'failed'|'complete'|'paused';
type Props={label:string;variant?:'inline'|'chat'|'content'|'compact';state?:AiActivityState;detail?:React.ReactNode;facts?:React.ReactNode;actions?:React.ReactNode;skeleton?:boolean;className?:string;announce?:boolean};

/** Presentation only: callers own task truth, persistence and available actions. */
export function AiActivity({label,variant='inline',state='running',detail,facts,actions,skeleton=false,className,announce=true}:Props){
 const uiText=useUiText();
 const active=state==='queued'||state==='running'||state==='reconnecting';
 const size=variant==='content'?44:variant==='chat'?32:20;
 return <div className={cn('ai-activity',`ai-activity-${variant}`,className)} data-state={state} data-active={active}>
  {variant==='compact'?(active&&<Spinner className="ai-activity-spinner" aria-hidden="true" role={undefined}/>):<span className="ai-activity-avatar" aria-hidden="true"><img src="/avatars/xiaotuanzi-teacher.svg" alt="" width={size} height={size} draggable={false}/></span>}
  <div className="ai-activity-body">
   <div className="ai-activity-status" role={announce?state==='failed'?'alert':'status':undefined} aria-live={announce?state==='failed'?'assertive':'polite':undefined} aria-atomic={announce?true:undefined}><div className="ai-activity-heading"><p className="ai-activity-label">{uiText(label)}</p>{active&&variant!=='compact'&&<span className="ai-activity-dots" aria-hidden="true"><i/><i/><i/></span>}</div>{detail&&<div className="ai-activity-detail">{typeof detail==='string'?uiText(detail):detail}</div>}</div>
   {facts&&<div className="ai-activity-facts">{facts}</div>}
   {skeleton&&variant==='content'&&state==='running'&&<div className="ai-activity-skeleton" aria-hidden="true"><Skeleton className="h-3 w-4/5"/><Skeleton className="h-3 w-full"/><Skeleton className="h-3 w-3/5"/></div>}
   {actions&&<div className="ai-activity-actions">{actions}</div>}
  </div>
 </div>;
}

/** Reserve both labels' natural width without delaying submission feedback. */
export function AiButtonLabel({busy,label,pendingLabel='正在提交…'}:{busy:boolean;label:string;pendingLabel?:string}){
 const uiText=useUiText();
 return <span className="ai-button-label"><span aria-hidden={busy} data-visible={!busy}>{uiText(label)}</span><span aria-hidden={!busy} data-visible={busy}>{uiText(pendingLabel)}</span></span>;
}
