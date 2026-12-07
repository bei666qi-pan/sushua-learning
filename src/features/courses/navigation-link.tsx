'use client';
import React from 'react';
import Link from 'next/link';
import {usePathname} from 'next/navigation';
import {runNoteNavigation} from './note-edit-navigation';
import {NavigationLink} from '@/components/study/navigation-link';

const viewParameters=new Set(['tab','view','mode','activity','document','session','episode','section','note','readingChapter','chapter','retest','attempt','task']);
export function isCourseViewNavigation(pathname:string|null,href:string){
 if(!pathname||!/^\/courses\/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(pathname)||!href.startsWith('/')||href.startsWith('//'))return false;
 try{const target=new URL(href,'http://course.local');return target.pathname===pathname&&!target.hash&&[...target.searchParams.keys()].every(key=>viewParameters.has(key));}catch{return false;}
}

/** Course views already read their own data; query changes do not need another server render. */
export function CourseNavigationLink({href,children,onClick,replace,...props}:Omit<React.ComponentProps<typeof Link>,'href'>&{href:string}){
 const local=isCourseViewNavigation(usePathname(),href);
 if(!local)return <NavigationLink {...props} href={href} replace={replace} onClick={onClick}>{children}</NavigationLink>;
 return <Link {...props} href={href} replace={replace} prefetch={false} onClick={event=>{
  onClick?.(event);
  const target=event.currentTarget.getAttribute('target');
  if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||target&&target!=='_self'||event.currentTarget.hasAttribute('download'))return;
  event.preventDefault();
  if(window.location.pathname+window.location.search===href)return;
  void runNoteNavigation(()=>window.history[replace?'replaceState':'pushState'](null,'',href));
 }}>{children}</Link>;
}
