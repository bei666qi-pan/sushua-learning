'use client';
import {useUiText} from '@/i18n/text';

import React,{createContext,useContext,useState,useRef,useEffect,useMemo} from 'react';
import {createPortal} from 'react-dom';
import {ChevronLeft,ChevronRight,ChevronDown,Check,ListTree} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription,DialogTrigger} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';

export type ReadingAnchorItem={id:string;title:string;depth:number;chapterId?:string;onSelect:()=>void|Promise<boolean|void>};
export const ReadingAnchorsContext=createContext<React.Dispatch<React.SetStateAction<ReadingAnchorItem[]>>|null>(null);
export const SourceReadingAnchorsContext=createContext<{items:ReadingAnchorItem[];setItems:React.Dispatch<React.SetStateAction<ReadingAnchorItem[]>>}|null>(null);
export function SourceReadingAnchorsProvider({children}:{children:React.ReactNode}){
 const parent=useContext(SourceReadingAnchorsContext),[items,setItems]=useState<ReadingAnchorItem[]>([]),value=useMemo(()=>({items,setItems}),[items]);
 return parent?children:<SourceReadingAnchorsContext.Provider value={value}>{children}</SourceReadingAnchorsContext.Provider>;
}
export const ReadingControlsContext=createContext<HTMLElement|null>(null);
export const ReadingActionsContext=createContext<HTMLElement|null>(null);
export function ReadingControls({children}:{children:React.ReactNode}){const target=useContext(ReadingControlsContext);return target?createPortal(children,target):children;}
export function ReadingActions({children}:{children:React.ReactNode}){const target=useContext(ReadingActionsContext);return target?createPortal(children,target):children;}
export function ReadingNavigation({items:providedItems,selected,onSelect,busy=false,label='章节',more,onMore,anchors=[],onCloseAutoFocus,onOpenChange}:{items:Array<{id:string;title:string}>;selected:string;onSelect:(id:string)=>void|Promise<boolean|void>;busy?:boolean;label?:string;more?:boolean;onMore?:()=>void;anchors?:ReadingAnchorItem[];onCloseAutoFocus?:(event:Event)=>void;onOpenChange?:(open:boolean)=>void}){
 const uiText = useUiText();

 const [open,setOpen]=useState(false),[query,setQuery]=useState(''),[selecting,setSelecting]=useState(false),[error,setError]=useState('');
 const lock=useRef(false);useEffect(()=>{if(!open){setQuery('');setError('');}},[open]);
 async function select(action:()=>void|Promise<boolean|void>,close=false){if(lock.current)return;lock.current=true;setSelecting(true);setError('');try{if(await action()!==false&&close)setOpen(false);}catch(error){setError(error instanceof Error?error.message:'暂时无法切换，请重试。');}finally{lock.current=false;setSelecting(false);}}
 const disabled=busy||selecting,items=providedItems.map((item,index)=>({...item,title:item.title.trim()||`${uiText(label)} ${index+1}`}));
 const index=items.findIndex(i=>i.id===selected),current=items[index];
 const paged=items.length>1||!!more,availableAnchors=anchors.filter(a=>a.depth!==0||a.title!==current?.title);
 if(!paged&&!availableAnchors.length)return null;
 const keyword=query.trim().toLocaleLowerCase(),visible=items.filter(i=>i.title.toLocaleLowerCase().includes(keyword)),visibleAnchors=availableAnchors.filter(a=>a.title.toLocaleLowerCase().includes(keyword));
 return <nav className="reading-navigation" data-paged={paged} aria-label={uiText("{v0}导航", {v0: uiText(label)})}>
  {items.length>1&&<Button variant="ghost" size="icon" aria-label={uiText("上一{v0}", {v0: String(label==='资料页'?uiText("页"):label==='小节'?uiText("节"):uiText("章"))})} disabled={disabled||index<=0} onClick={()=>void select(()=>onSelect(items[index-1].id))}><ChevronLeft/></Button>}
  <Dialog open={open} onOpenChange={value=>{setOpen(value);onOpenChange?.(value);if(!value)setQuery('');}}>
   <DialogTrigger asChild><Button variant="ghost" size={paged?'default':'icon'} className="reading-directory-trigger" aria-label={uiText("选择{v0}", {v0: uiText(label)})} title={paged?current?.title:uiText("{v0}目录", {v0: uiText(label)})} disabled={disabled}>{paged?<><span className="reading-directory-title">{current?.title??uiText("{v0}目录", {v0: uiText(label)})}</span><span className="reading-directory-position">{index<0?'—':index+1}<span> / {items.length}{more?'+':''}</span></span><ChevronDown/></>:<ListTree/>}</Button></DialogTrigger>
   <DialogContent className="note-outline-dialog" onCloseAutoFocus={onCloseAutoFocus}><DialogHeader><DialogTitle>{uiText(label)}{uiText("目录")}</DialogTitle><DialogDescription className="sr-only">{uiText("选择要阅读的内容。")}</DialogDescription></DialogHeader>
    {items.length+anchors.length>12&&<Input type="search" aria-label={uiText("搜索{v0}", {v0: uiText(label)})} placeholder={uiText("搜索{v0}", {v0: uiText(label)})} value={query} onChange={e=>setQuery(e.target.value)}/>}
    {error&&<p role="alert">{uiText.error(error)}</p>}
    <div className="reading-directory-list">{items.map(item=>{
     const children=visibleAnchors.filter(a=>a.chapterId===item.id||!a.chapterId&&item.id===selected);
     if(!visible.includes(item)&&!children.length)return null;
     return <React.Fragment key={item.id}>{visible.includes(item)&&<Button variant="ghost" disabled={disabled} aria-current={item.id===selected?'page':undefined} onClick={()=>void select(()=>onSelect(item.id),true)}><span className="reading-directory-number">{String(items.indexOf(item)+1).padStart(2,'0')}</span><span className="reading-directory-item-title">{item.title}</span>{item.id===selected&&<Check size={16}/>}</Button>}{children.map(a=><Button variant="ghost" disabled={disabled} key={a.id} style={{paddingLeft:16+Math.max(1,a.depth)*12}} onClick={()=>void select(a.onSelect,true)}>{a.title}</Button>)}</React.Fragment>;
    })}{!visible.length&&!visibleAnchors.length&&<p>{uiText("没有匹配内容")}</p>}{more&&<Button variant="ghost" disabled={disabled} onClick={onMore}>{uiText("加载更多")}</Button>}</div>
   </DialogContent>
  </Dialog>
  {items.length>1&&<Button variant="ghost" size="icon" aria-label={uiText("下一{v0}", {v0: String(label==='资料页'?uiText("页"):label==='小节'?uiText("节"):uiText("章"))})} disabled={disabled||index<0||index>=items.length-1} onClick={()=>void select(()=>onSelect(items[index+1].id))}><ChevronRight/></Button>}
 </nav>;
}
