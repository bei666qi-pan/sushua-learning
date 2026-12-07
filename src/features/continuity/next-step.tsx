'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useState} from 'react';
import {NavigationLink as Link} from '@/components/study/navigation-link';
import {Button} from '@/components/ui/button';
import {learningFetch} from '@/features/auth/learning-session';
import {targetKey,type LearningTarget,type LearningAction} from './model';
export function NextLearningStep({exclude,secondary=false,documentVersionIds=[]}:{exclude?:LearningTarget;secondary?:boolean;documentVersionIds?:string[]}){
 const uiText = useUiText();

 const [next,setNext]=useState<LearningAction>();const key=exclude?targetKey(exclude):'',workspaceId=exclude?.workspaceId;
 const documents=documentVersionIds.join(',');
 useEffect(()=>{const controller=new AbortController();void learningFetch('/api/v1/today',{signal:controller.signal,cache:'no-store'}).then(r=>r.ok?r.json():null).then(value=>{const actions:LearningAction[]=(value?.data?.learningActions??[]).filter((a:LearningAction)=>!a.target||targetKey(a.target)!==key);setNext(actions.find(a=>workspaceId&&a.target?.workspaceId===workspaceId&&a.target.documentVersionId&&documents.split(',').includes(a.target.documentVersionId))??actions.find(a=>workspaceId&&a.target?.workspaceId===workspaceId)??actions[0]);}).catch(()=>{});return()=>controller.abort();},[key,workspaceId,documents]);
 return <div className="learning-next-step">{next&&<Button variant={secondary?'ghost':'default'} asChild><Link href={next.href}>{uiText(next.cta)}</Link></Button>}<Button variant="ghost" asChild><Link href="/home">{uiText("先到这里")}</Link></Button></div>;
}
