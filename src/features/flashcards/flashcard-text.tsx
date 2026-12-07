'use client';
import React,{useEffect,useRef} from 'react';
import renderMathInElement from 'katex/contrib/auto-render';

/** Preserve the stored text; KaTeX only interprets explicit math delimiters. */
export function FlashcardText({text}:{text:string}){
 const element=useRef<HTMLSpanElement>(null);
 useEffect(()=>{
  if(!element.current)return;
  renderMathInElement(element.current,{delimiters:[
   {left:'$$',right:'$$',display:true},{left:'\\[',right:'\\]',display:true},
   {left:'\\(',right:'\\)',display:false},{left:'$',right:'$',display:false},
  ],trust:false,throwOnError:false,strict:'ignore',maxExpand:1000,ignoredClasses:['katex','katex-display']});
 },[text]);
 return <span ref={element} className="whitespace-pre-wrap">{text}</span>;
}
