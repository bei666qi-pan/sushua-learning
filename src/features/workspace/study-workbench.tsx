'use client';
import {useUiText} from '@/i18n/text';

import React from 'react';
import Link from 'next/link';
import {Icon} from '@/components/study/icon';
import {PageHeading} from '@/components/study/primitives';
import {studyEntryHref} from './navigation';
import type {StudyCapabilities} from './study-capabilities';
import type {WorkspaceListItem} from './client';
import {useStudyLibrary} from './use-study-library';
import {recentDestination} from './recent-study';
import {LibraryList} from './library-list';
import {HomeTeacher} from '../tutoring/home-teacher';
export function StudyWorkbench({capabilities}:{capabilities:StudyCapabilities}){
 const uiText = useUiText();

 const {items,banks,recent,loading,error}=useStudyLibrary(capabilities.library);
 const recentHref=!loading&&!error&&recent&&(recent.kind==='bank'||(capabilities.library&&((recent.kind==='practice'&&capabilities.practice)||(recent.kind==='reviews'&&capabilities.reviews))))?recentDestination(recent):null;
 const recentTitle=recent?(recent.kind==='bank'?banks.find(bank=>bank.slug===recent.id)?.title:items.find(item=>item.id===recent.id)?.title)||recent.title:'';

 const entry=(intent:'reviews'|'wrong'|'practice'|'cards')=>studyEntryHref(intent,error||loading?[]:items);
 return <main className="study-shell home-workbench">
  <PageHeading title={<>{uiText("所有资料，")}<span className="study-title-brush">{uiText("上传即刷")}</span></>}/>
  <div className="home-upload-entries" aria-label={uiText("上传与整理")}>
   <section className="resume-panel home-material-entry" aria-label={uiText("资料解析")}>
    <div className="home-upload-intro"><span className="home-upload-icon"><Icon name="upload"/></span><div><h2>{uiText("资料解析")}</h2><p>{uiText("根据知识内容生成新题")}</p></div></div>
    <div className="resume-actions"><Link className="study-button" href="/upload?mode=material">{uiText("上传资料")}<Icon name="arrow"/></Link></div>
   </section>
   <section className="resume-panel home-original-entry" aria-label={uiText("原题题库")}>
    <div className="home-upload-intro"><span className="home-upload-icon"><Icon name="book"/></span><div><h2>{uiText("原题题库")}</h2><p>{uiText("提取文件中已有的题目")}</p></div></div>
    <div className="resume-actions"><Link className="study-outline-button" href="/upload?mode=questions">{uiText("上传原题")}<Icon name="arrow"/></Link></div>
   </section>
  </div>
  <HomeBackgroundStatus items={items}/>
  <div className="home-learning-tools">
   {recentHref&&<section className="home-recent-study" aria-label={uiText("上次学到")}><span className="home-recent-icon"><Icon name={recent!.kind==='reviews'?'cards':'book'}/></span><div><span>{uiText("上次学到")}</span><p title={recentTitle}>{recentTitle}</p></div><Link className="study-text-link" href={recentHref}>{recent!.kind==='reviews'?uiText("继续复习"):uiText("继续刷题")}<Icon name="arrow"/></Link></section>}
   {<nav className="home-review-links" aria-label={uiText("复习入口")}>{capabilities.wrong&&<Link href={entry('wrong')}><Icon name="repeat"/>{uiText("错题重练")}</Link>}{capabilities.reviews&&<Link href={entry('reviews')}><Icon name="cards"/>{uiText("闪卡复习")}</Link>}<HomeTeacher/></nav>}
  </div>
  <LibraryList capabilities={capabilities} compact/>
  <div className="home-secondary"><Link href="/explore" className="study-text-link">{uiText("发现题库广场")}<Icon name="arrow"/></Link>{capabilities.cards&&<Link href={entry('cards')}>{uiText("卡组管理")}</Link>}</div>
 </main>;
}
export function HomeBackgroundStatus({items}:{items:readonly WorkspaceListItem[]}){
 const uiText = useUiText();

 const active=items.filter(item=>['waiting','running'].includes(item.processingState??''));
 const capacity=items.find(item=>['rate_limited','ai_queued'].includes(item.processingError??''));
 const budget=items.find(item=>/budget|quota/.test(item.processingError??''));
 if(active.length)return <p className="home-background-status" role="status"><span aria-hidden="true"/>{active.length} {uiText("份资料正在后台整理，完成后会自动出现在下方。")}</p>;
 if(capacity)return <p className="home-background-status is-notice" role="status">{uiText("当前并发较高，“")}{capacity.title}{uiText("”已暂停，可稍后从学习记录继续。")}</p>;
 if(budget)return <p className="home-background-status is-notice" role="status">“{budget.title}{uiText("”本次预算已达上限，已生成的题目仍会保留。")}</p>;
 return null;
}
