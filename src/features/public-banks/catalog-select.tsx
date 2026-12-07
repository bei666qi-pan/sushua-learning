'use client';
import {useUiText} from '@/i18n/text';
import React,{useEffect,useId,useRef,useState} from 'react';
import {Icon} from '@/components/study/icon';

export function CatalogSelect({name,label,placeholder,options,defaultValue}:{name:string;label:string;placeholder:string;options:readonly string[];defaultValue:string}){
 const uiText=useUiText();
 const id=useId(),container=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null),list=useRef<HTMLDivElement>(null);
 const values=['',...options];
 const [value,setValue]=useState(defaultValue),[open,setOpen]=useState(false),[active,setActive]=useState(Math.max(0,values.indexOf(defaultValue)));
 const search=useRef({text:'',time:0});
 function show(){setActive(Math.max(0,values.indexOf(value)));setOpen(true);}
 function close(focus=false){setOpen(false);if(focus)trigger.current?.focus();}
 function choose(index:number){
  const form=container.current?.closest('form');
  setValue(values[index]);close(true);
  // Apply a category as soon as it is chosen. Waiting for a second, separate
  // submit made the control look inert, especially on touch screens.
  queueMicrotask(()=>form?.requestSubmit());
 }
 useEffect(()=>{if(!open)return;list.current?.focus();const outside=(e:PointerEvent)=>{if(!container.current?.contains(e.target as Node))setOpen(false);};document.addEventListener('pointerdown',outside);return()=>document.removeEventListener('pointerdown',outside);},[open]);
 useEffect(()=>{if(open)document.getElementById(`${id}-option-${active}`)?.scrollIntoView?.({block:'nearest'});},[active,open,id]);
 return <div className="explore-select" ref={container} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setOpen(false);}}>
  <span id={`${id}-label`}>{label}</span><input type="hidden" name={name} value={value}/>
  <button ref={trigger} type="button" className="catalog-select-trigger" aria-haspopup="listbox" aria-expanded={open} aria-controls={open?`${id}-list`:undefined} aria-labelledby={`${id}-label ${id}-value`} onClick={()=>open?close():show()} onKeyDown={e=>{if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();show();}}}><span id={`${id}-value`}>{uiText(value)||placeholder}</span><Icon name="chevron"/></button>
  {open&&<div id={`${id}-list`} ref={list} className="catalog-select-menu" role="listbox" tabIndex={-1} aria-labelledby={`${id}-label`} aria-activedescendant={`${id}-option-${active}`} onKeyDown={e=>{
   if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);}else if(e.key==='Tab'){close();}else if(e.key==='Enter'||e.key===' '){e.preventDefault();choose(active);}else if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){e.preventDefault();setActive(i=>e.key==='Home'?0:e.key==='End'?values.length-1:Math.max(0,Math.min(values.length-1,i+(e.key==='ArrowDown'?1:-1))));}else if(e.key.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey){const now=Date.now();search.current={text:(now-search.current.time<700?search.current.text:'')+e.key,time:now};const match=values.findIndex(v=>uiText(v).toLowerCase().startsWith(search.current.text.toLowerCase()));if(match>=0)setActive(match);}
  }}>{values.map((item,index)=><div key={item} id={`${id}-option-${index}`} role="option" aria-selected={value===item} className="catalog-select-option" data-active={active===index} onPointerMove={()=>setActive(index)} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(index)}><span>{uiText(item)||placeholder}</span>{value===item&&<Icon name="check"/>}</div>)}</div>}
 </div>;
}
