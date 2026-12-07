'use client';
import {useUiText} from '@/i18n/text';


import React,{useRef} from 'react';
import Link, {useLinkStatus} from 'next/link';
import {hasNoteEditGuard,runNoteNavigation} from '@/features/courses/note-edit-navigation';

function NavigationStatus() {
 const uiText = useUiText();

  const {pending} = useLinkStatus();
  return pending ? <span className="navigation-pending" data-navigation-pending="" role="status">
    {uiText("正在打开…")}</span> : null;
}

// These few primary destinations should be ready before the user clicks,
// including dynamic routes that Next's automatic prefetch otherwise skips.
export function NavigationLink({children,onClick,...props}: React.ComponentProps<typeof Link>) {
  const replay=useRef(false);
  return <Link {...props} prefetch={props.prefetch??true} onClick={event=>{
    if(replay.current){replay.current=false;return;}
    onClick?.(event);
    if(event.defaultPrevented||!hasNoteEditGuard()||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||props.target&&props.target!=='_self'||props.download||typeof props.href!=='string')return;
    event.preventDefault();const anchor=event.currentTarget;void runNoteNavigation(()=>{if(!anchor.isConnected)return;replay.current=true;anchor.click();replay.current=false;});
  }}>{children}<NavigationStatus/></Link>;
}
