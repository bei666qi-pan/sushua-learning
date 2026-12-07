'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useRef,useState} from 'react';
import {ExternalLink} from 'lucide-react';

/** One source surface: alongside the review on desktop, a native modal on phones. */
export function ReviewLayout({children,source,sourceLabel='原文依据',sourceIntro='对照摘录，核对题目与答案。'}:{children:React.ReactNode;source:React.ReactNode;sourceLabel?:string;sourceIntro?:string}){
 const uiText = useUiText();
 const label=uiText(sourceLabel),intro=uiText(sourceIntro);

 const [mobile,setMobile]=useState<boolean|null>(null),[open,setOpen]=useState(false);
 const dialog=useRef<HTMLDialogElement>(null),trigger=useRef<HTMLButtonElement>(null);
 useEffect(()=>{const media=window.matchMedia('(max-width: 767px)');const update=()=>setMobile(media.matches);update();media.addEventListener('change',update);return()=>media.removeEventListener('change',update);},[]);
 return <div className="study-review-grid"><div className="study-review-content">{mobile&&<button ref={trigger} className="study-outline-button source-drawer-trigger" aria-haspopup="dialog" onClick={()=>{setOpen(true);dialog.current?.showModal();}}>{uiText("查看{v0}",{v0:label})}<ExternalLink aria-hidden="true" size={16}/></button>}{children}</div>
 {mobile===null?null:mobile?<dialog ref={dialog} className="study-source-drawer" aria-label={label} onClose={()=>{setOpen(false);trigger.current?.focus();}}><div className="source-drawer-heading"><div><h2>{label}</h2>{intro&&<p>{intro}</p>}</div><button className="study-outline-button" onClick={()=>dialog.current?.close()}>{uiText("返回题目")}</button></div>{open?source:null}</dialog>:<aside className="study-review-source" aria-label={label}><h2>{label}</h2>{intro&&<p className="review-source-intro">{intro}</p>}{source}</aside>}
 </div>;
}
