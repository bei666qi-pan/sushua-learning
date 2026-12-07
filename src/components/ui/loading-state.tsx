'use client';
import React from 'react';
import {useUiText} from '@/i18n/text';
import {Spinner} from './spinner';
import {AiActivity} from './ai-activity';
import {Skeleton} from './skeleton';

/** Pending work keeps its place without replacing content that is already readable. */
export function LoadingState({label,skeleton=false,ai=false}:{label:string;skeleton?:boolean;ai?:boolean}){
 const uiText=useUiText();
 if(ai)return <AiActivity label={uiText(label)} variant={skeleton?'content':'inline'} skeleton={skeleton}/>;
 return <div role="status" aria-live="polite" className="py-4 text-sm text-muted-foreground">
  <span className="flex items-center gap-2"><Spinner aria-hidden="true" className="text-primary"/>{uiText(label)}</span>
  {skeleton&&<div aria-hidden="true" className="mt-6 flex flex-col gap-4 motion-reduce:[&_*]:animate-none"><Skeleton className="h-6 w-2/3"/><Skeleton className="h-4 w-full"/><Skeleton className="h-4 w-5/6"/><Skeleton className="h-4 w-3/4"/></div>}
 </div>;
}
