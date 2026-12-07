'use client';
import React from 'react';

export function LearningCard({children,revealed=false,className='',label}:{children:React.ReactNode;revealed?:boolean;className?:string;label:string}){
 return <section aria-label={label} className={`learning-card ${revealed?'is-revealed':'is-front'} ${className}`}><div className="learning-card-face" key={revealed?'back':'front'}>{children}</div></section>;
}
export function RatingIcon({mood}:{mood:'again'|'hard'|'good'|'easy'}){
 return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="12" cy="12" r="9"/><path d="M8 9h.01M16 9h.01" strokeWidth="3" strokeLinecap="round"/>{mood==='again'?<path d="M8 16q4-5 8 0"/>:mood==='hard'?<path d="M8 15h8"/>:<path d={mood==='easy'?'M7 13h10q-1 7-5 5q-4-1-5-5Z':'M8 14q4 5 8 0'}/>}</svg>;
}
export function RatingButton({rating,label,detail,disabled,onClick,buttonRef}:{rating:'again'|'hard'|'good'|'easy';label:string;detail?:string;disabled?:boolean;onClick:()=>void;buttonRef?:React.Ref<HTMLButtonElement>}){
 return <button ref={buttonRef} type="button" aria-label={label} data-rating={rating} disabled={disabled} onClick={onClick} className="learning-rating"><RatingIcon mood={rating}/><span><strong>{label}</strong>{detail&&<small>{detail}</small>}</span></button>;
}
export function learningShortcutBlocked(event:KeyboardEvent){
 const target=event.target;
 return event.defaultPrevented||event.repeat||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||!!document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]')||target instanceof window.HTMLElement&&!(target.closest('.learning-ratings')&&/^[1-4]$/.test(event.key))&&!!target.closest('input,textarea,select,button,a,summary,[contenteditable="true"],[role="textbox"]');
}
