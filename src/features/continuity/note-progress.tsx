'use client';
import {useUiText} from '@/i18n/text';

import {trackLearningEvent} from '@/features/analytics/tracker';
import React,{useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {NavigationLink} from '@/components/study/navigation-link';
import {useContinuity} from './use-continuity';
import {targetKey,type LearningTarget} from './model';

export function NoteReadingProgress({learnerId,target,version,enabled=true,onPractice,practiceHref,onRestoreBlock,positionKey=0}:{learnerId:string;target:LearningTarget;version:number;enabled?:boolean;onPractice?:()=>void;practiceHref?:string;onRestoreBlock?:(index:number)=>void;positionKey?:number}){
 const uiText = useUiText();

 const anchor=useRef<HTMLElement>(null),{restored,update,error}=useContinuity(enabled?learnerId:undefined,enabled?target:undefined),[done,setDone]=useState(false);
 const read=useRef(false),block=useRef(0),identity=targetKey(target),restoredIdentity=useRef('');
 const restoreBlock=useRef(onRestoreBlock);restoreBlock.current=onRestoreBlock;
 useEffect(()=>{if(!restored||!enabled)return;setDone(restored.entry?.status==='complete');const key=`${learnerId}:${identity}:${version}`;if(restoredIdentity.current===key)return;restoredIdentity.current=key;const root=anchor.current?.closest('article'),blocks=root?.querySelectorAll<HTMLElement>('.tiptap > *, .ProseMirror > *');if(restored.entry?.cursor.noteVersion===version&&blocks?.length){block.current=Math.min(restored.entry.cursor.block??0,blocks.length-1);restoreBlock.current?.(block.current);if(block.current>0)blocks[block.current]?.scrollIntoView({block:'start'});}read.current=true;trackLearningEvent('continuation_learning_started',identity);
 },[restored,enabled,version,identity,learnerId]);
 useEffect(()=>{if(!enabled)return;let frame=0;const root=anchor.current?.closest('article');const save=()=>{if(!read.current||document.visibilityState==='hidden')return;const blocks=root?.querySelectorAll<HTMLElement>('.tiptap > *, .ProseMirror > *');if(blocks?.length){let index=-1;blocks.forEach((element,i)=>{if(element.classList.contains('note-reader-hidden'))return;if(index<0||element.getBoundingClientRect().top<160)index=i;});if(index>=0)block.current=index;}const end=anchor.current?.getBoundingClientRect(),lastPage=root?.querySelector('[data-note-chapter-last]')?.getAttribute('data-note-chapter-last')!=='false';update({noteVersion:version,block:block.current,atEnd:lastPage&&!!end&&end.top<=window.innerHeight},done?'complete':'active');};const scroll=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(save);};const timer=setTimeout(save,1200);window.addEventListener('scroll',scroll,true);return()=>{clearTimeout(timer);cancelAnimationFrame(frame);window.removeEventListener('scroll',scroll,true);};},[enabled,done,version,identity,update,restored,positionKey]);
 if(!enabled)return null;
 return <footer ref={anchor} className={onPractice||practiceHref||error?'note-reading-continuation':undefined}>{(onPractice||practiceHref)&&<div className="learning-next-step"><Button asChild={!!practiceHref} onClick={practiceHref?undefined:onPractice}>{practiceHref?<NavigationLink href={practiceHref}>{uiText("开始练习")}</NavigationLink>:uiText("准备练习")}</Button></div>}{error&&<p role="status" className="v2-muted">{uiText.error(error)}</p>}</footer>;
}
