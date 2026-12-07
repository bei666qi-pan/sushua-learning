'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect} from 'react';
import {ArrowRight,BookOpen,Mic,Upload} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {NavigationLink} from '@/components/study/navigation-link';
import {trackLearningEvent} from '@/features/analytics/tracker';
import {SAMPLE_TITLE,SAMPLE_VERSION,STARTER_IMPORT_HREF} from './sample';
import {useSampleCompleted} from './progress';
import {HomePositioning} from '@/features/courses/home-positioning';

export function StarterHome({learnerId,preview=false}:{learnerId?:string;preview?:boolean}){
 const uiText = useUiText();

 const completed=useSampleCompleted(preview?undefined:learnerId);
 useEffect(()=>{if(learnerId&&!preview)trackLearningEvent('starter_home_shown',`${learnerId}:${SAMPLE_VERSION}`);},[learnerId,preview]);
 const ownMaterial=()=>{if(!preview)trackLearningEvent('starter_material_opened');};
 return <section className="starter-home" aria-label={uiText("首次体验")}>
  <header className="starter-heading">{completed?<h1>{uiText("开始今天的学习")}</h1>:<HomePositioning/>}</header>
  {!completed&&<article className="starter-sample-card">
   <div className="starter-sample-meta"><span className="starter-sample-label"><BookOpen aria-hidden="true"/>{uiText("体验示例")}</span><span>{uiText("1 段笔记 · 1 道题")}</span></div>
   <div className="starter-sample-content"><h2>{uiText(SAMPLE_TITLE)}</h2><p>{uiText("冰淇淋销量与游泳人数一起上升，说明了什么？")}</p></div>
   <Button asChild><NavigationLink href="/try">{uiText("开始体验")}<ArrowRight data-icon="inline-end"/></NavigationLink></Button>
  </article>}
  <div className="starter-own-actions">
   <Button variant={completed?'default':'outline'} asChild><NavigationLink href={STARTER_IMPORT_HREF} onClick={ownMaterial}><Upload data-icon="inline-start"/>{completed?uiText("导入资料"):uiText("用我的资料试试")}</NavigationLink></Button>
   <Button variant="outline" asChild><NavigationLink href="/classroom"><Mic data-icon="inline-start"/>{uiText("开始上课")}</NavigationLink></Button>
  </div>
 </section>;
}
