'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useRef} from 'react';
import {ChevronRight,Pin,type LucideIcon} from 'lucide-react';
import {TrailingActions,SwipeableListItem,SwipeAction,Type} from 'react-swipeable-list';
import {CourseNavigationLink as Link} from './navigation-link';

export type ContentStatus={label:string;tone:'pending'|'attention'};
export type ContentActions={archived?:boolean;pinned?:boolean;disabled?:boolean;onArchive:()=>void;onPin:()=>void};
export function CourseContentRow({title,href,icon:Icon,typeLabel,meta,status,actions}:{title:string;href:string;icon:LucideIcon;typeLabel:string;meta?:string;status?:ContentStatus;actions?:ContentActions}){
 const uiText = useUiText();

 const swiping=useRef(false),release=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 useEffect(()=>()=>clearTimeout(release.current),[]);
 const pinLabel=actions?.pinned?'取消置顶':'置顶',archiveLabel=actions?.archived?'恢复':'归档';
 const row=<><Link draggable={false} className="course-folder-lesson" href={href} onClickCapture={event=>{if(swiping.current){event.preventDefault();event.stopPropagation();}}}>
  <span className="course-folder-lesson-icon"><Icon size={20} aria-hidden="true"/></span>
  <span className="course-folder-lesson-copy"><strong>{title}{actions?.pinned&&<Pin className="course-pinned-icon" aria-label={uiText("已置顶")}/>}</strong><small><span className="course-content-type">{typeLabel}</span>{meta&&<span>{meta}</span>}{status&&<span className={`course-content-status is-${status.tone}`}>{status.label}</span>}</small></span>
  <ChevronRight size={18} aria-hidden="true"/>
 </Link></>;
 if(!actions)return <li>{row}</li>;
 const trailing=<TrailingActions><SwipeAction onClick={()=>{if(!actions.disabled)actions.onPin();}}><button type="button" className="course-swipe-pin" aria-label={`${pinLabel}${title}`} disabled={actions.disabled}>{pinLabel}</button></SwipeAction><SwipeAction onClick={()=>{if(!actions.disabled)actions.onArchive();}}><button type="button" className="course-swipe-archive" aria-label={`${archiveLabel}${title}`} disabled={actions.disabled}>{archiveLabel}</button></SwipeAction></TrailingActions>;
 return <li className="has-actions"><SwipeableListItem listType={Type.IOS} fullSwipe={false} blockSwipe={actions.disabled} trailingActions={trailing} onClick={()=>{}} onSwipeStart={()=>{clearTimeout(release.current);swiping.current=true;}} onSwipeEnd={()=>{release.current=setTimeout(()=>{swiping.current=false;},250);}}>{row}</SwipeableListItem></li>;
}
