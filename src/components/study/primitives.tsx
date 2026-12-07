'use client';
import React,{useEffect,useRef} from 'react';
import Link from 'next/link';
import {Icon} from './icon';
import {StudyMascot} from './study-mascot';
import {cn} from '@/lib/utils';
export function ActionLink({href,children,secondary=false,...props}:React.ComponentProps<typeof Link>&{secondary?:boolean}){return <Link {...props} href={href} className={secondary?'study-outline-button':'study-button'}>{children}</Link>;}
export function PageHeading({title,description,children}:{title:React.ReactNode;description?:string;children?:React.ReactNode}){return <header className="study-heading"><div><h1>{title}</h1>{description&&<p>{description}</p>}</div>{children}</header>;}
export function EmptyState({title,description,children,error=false,mascot=!error,className}:{title:string;description?:string;children?:React.ReactNode;error?:boolean;mascot?:boolean;className?:string}){return <div className={cn('study-empty',mascot&&'study-empty-friendly',className)} role={error?'alert':'status'}>{mascot&&<StudyMascot/>}<div className="study-empty-copy"><h2>{title}</h2>{description&&<p>{description}</p>}{children&&<div className="ui-actions">{children}</div>}</div></div>;}
export function MoreMenu({label='更多操作',triggerText,children}:{label?:string;triggerText?:string;children:React.ReactNode}){
 const ref=useRef<HTMLDetailsElement>(null);
 useEffect(()=>{const close=(event:PointerEvent)=>{if(ref.current&&!ref.current.contains(event.target as Node))ref.current.open=false;};document.addEventListener('pointerdown',close);return()=>document.removeEventListener('pointerdown',close);},[]);
 return <details ref={ref} className={`ui-menu${triggerText?' ui-menu-labeled':''}`} onKeyDown={event=>{if(event.key==='Escape'&&ref.current){ref.current.open=false;ref.current.querySelector('summary')?.focus();}}}><summary aria-label={label} title={label}><Icon name="more"/>{triggerText&&<span>{triggerText}</span>}</summary><div className="ui-menu-content" onClick={event=>{if(ref.current){ref.current.open=false;if((event.target as HTMLElement).closest('button'))ref.current.querySelector('summary')?.focus();}}}>{children}</div></details>;
}
