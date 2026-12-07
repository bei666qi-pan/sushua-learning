'use client';
import {useUiText} from '@/i18n/text';
import {learningActionReason} from '@/features/continuity/action-copy';

import React,{useState,useEffect} from 'react';
import Link from 'next/link';
import {ArrowRight,Shuffle} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {trackLearningEvent} from '@/features/analytics/tracker';
import {saveCheckpoint} from '@/features/continuity/client';
import type {LearningAction} from '@/features/continuity/model';

export function HomeLearningActions({actions,learnerId,children,onSelect}:{actions:LearningAction[];learnerId?:string;children?:React.ReactNode;onSelect?:(id:string)=>void}){
 const uiText = useUiText();

 const [selected,setSelected]=useState<string>();
 const primary=actions.find(a=>a.id===selected)??actions[0],others=actions.filter(a=>a.id!==primary?.id);
 const primaryId=primary?.id;
 useEffect(()=>{if(primaryId)trackLearningEvent('continuation_shown',primaryId);},[primaryId]);
 function remember(a:LearningAction){if(a.target&&learnerId&&!(a.target.kind==='practice'&&!a.target.attemptId))void saveCheckpoint(learnerId,a.target,{},'active').catch(()=>{});}
 function change(){const next=actions[(actions.findIndex(a=>a.id===primary?.id)+1)%actions.length];if(!next)return;trackLearningEvent('continuation_changed');setSelected(next.id);onSelect?.(next.id);remember(next);}
 function open(a:LearningAction){trackLearningEvent('continuation_opened');try{sessionStorage.setItem('sushua:continuation-opened',String(Date.now()));}catch{}remember(a);}
 if(!primary&&!children)return null;
 return <section className="home-continuation" aria-label={uiText("接下来学什么")}>
  {primary&&<div className="home-continuation-main"><h2>{primary.title}</h2>{primary.reason&&<p>{learningActionReason(primary,uiText)}</p>}<div className="home-continuation-actions"><Button asChild><Link href={primary.href} onClick={()=>open(primary)}>{uiText(primary.cta)}<ArrowRight data-icon="inline-end"/></Link></Button>{others.length>0&&<Button variant="ghost" onClick={change}><Shuffle data-icon="inline-start"/>{uiText("换一个")}</Button>}</div></div>}
  {children}
  {others.length>0&&<section className="home-continuation-more" aria-labelledby="home-more-heading"><h2 id="home-more-heading">{uiText("其他")}</h2><ul className="home-continuation-others">{others.slice(0,3).map(a=><li key={a.id}><Link href={a.href} onClick={()=>open(a)}><span><strong>{a.title}</strong>{a.reason&&<small>{learningActionReason(a,uiText)}</small>}</span><span>{uiText(a.cta)}<ArrowRight size={15} aria-hidden="true"/></span></Link></li>)}</ul></section>}

 </section>;
}
