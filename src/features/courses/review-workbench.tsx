'use client';
import {useUiText} from '@/i18n/text';

import {taskHref} from './study-plan';
import React,{useState} from 'react';
import Link from 'next/link';
import {ArrowRight} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {CourseError,CourseLoading,SectionHeading} from './common';
import {useReviewSummary,type ReviewGroup as Group} from './use-review-summary';
export function ReviewWorkbench(){
 const uiText = useUiText();

 const {data,error,retry,retrying}=useReviewSummary();
 const [selected,setSelected]=useState('');
 const scope=selected;
 const matches=(row:{courseId:string})=>!scope||row.courseId===scope;
 const name=(id:string)=>data?.courses.find(c=>c.id===id)?.title??'课程';
 const row=(key:string,title:string,description:string,href:string,action:string)=><Link key={key} className="v2-review-row" href={href}><div><strong>{title}</strong><span>{description}</span></div><span className="v2-review-action">{action}<ArrowRight size={16}/></span></Link>;
 function section(group:Group,title:string,content:React.ReactNode){
  if(!data||data[group].state==='disabled'||(data[group].state==='ready'&&!content))return null;
  return <section className="v2-review-section" aria-label={title}><h2>{title}</h2>{data[group].state==='error'?<div className="v2-recovery" role="alert"><p>{title}{uiText("暂时无法读取。")}</p><Button variant="outline" disabled={retrying===group} onClick={()=>retry(group)}>{retrying===group?uiText("正在重试…"):uiText("重新加载")+title}</Button></div>:content}</section>;
 }
 const body=<>
  <div className="v2-review-heading"><SectionHeading title={uiText("复习")}/>
  {data&&data.courses.length>1&&<label className="v2-review-filter">{uiText("课程")}<select className="v2-select" aria-label={uiText("筛选复习课程")} value={selected} onChange={e=>setSelected(e.target.value)}><option value="">{uiText("全部课程")}</option>{data.courses.map(c=><option value={c.id} key={c.id}>{c.title}</option>)}</select></label>}
  </div>
  {error?<div className="v2-recovery"><CourseError message={uiText.error(error)}/><Button variant="outline" onClick={()=>retry()}>{uiText("重新加载复习内容")}</Button></div>:!data?<CourseLoading/>:null}
  {data&&<>
   {!error&&(['flashcards','wrong','plans'] as const).every(g=>data[g].state!=='error')&&!data.flashcards.items.filter(matches).some(x=>x.dueCount>0||x.newCount>0)&&!data.wrong.items.filter(matches).some(x=>x.count>0)&&!data.plans.items.filter(matches).length&&<p className="review-empty-inline">{uiText("暂无待复习内容。")}</p>}
   {section('flashcards','闪卡复习',data.flashcards.items.filter(matches).some(x=>x.dueCount>0||x.newCount>0)?<>
    {data.flashcards.items.filter(matches).filter(x=>x.dueCount>0).map(x=>row(x.courseId,name(x.courseId),`${x.dueCount} 张待复习`,`/reviews/${x.courseId}?queue=due`,'开始复习'))}
    {data.flashcards.items.filter(matches).some(x=>x.newCount>0)&&<details className="v2-new-cards" open={!data.flashcards.items.filter(matches).some(x=>x.dueCount>0)}><summary>{uiText("学习新卡")}</summary>{data.flashcards.items.filter(matches).filter(x=>x.newCount>0).map(x=>row(x.courseId,name(x.courseId),`${x.newCount} 张新卡`,`/reviews/${x.courseId}?queue=new`,'学习新卡'))}</details>}
   </>:null)}
   {section('wrong','错题回顾',data.wrong.items.filter(matches).some(x=>x.count>0)?<>{data.wrong.items.filter(matches).filter(x=>x.count>0).map(x=>row(x.courseId,name(x.courseId),`${x.count} 道历史错题`,`/wrong-questions/${x.courseId}`,'回顾错题'))}</>:null)}
   {section('plans','学习安排',data.plans.items.filter(matches).length?data.plans.items.filter(matches).map(t=>row(t.courseId+t.id,t.title,`${name(t.courseId)} · ${t.date}${t.minutes?` · ${t.minutes} 分钟`:''}`,taskHref(t.courseId,t),'开始学习')):null)}
   <Link className="v2-review-return" href="/home">{uiText("返回今日")}<ArrowRight size={16}/></Link>
  </>}
 </>;
 return <main className="v2-page v2-review-workbench">{body}</main>;
}
