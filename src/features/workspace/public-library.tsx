'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect} from 'react';
import Link from 'next/link';
import {ArrowRight} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Icon} from '@/components/study/icon';
import {EmptyState} from '@/components/study/primitives';
import {CatalogSelect} from '@/features/public-banks/catalog-select';
import {SUBJECTS,STAGES,BRAND_TAG,publicBankDisplayTitle,stageLabel,type PublicBank,type CatalogFilters} from '@/features/public-banks/catalog';
import {localeLabels,type Locale} from '@/i18n/locale';

export function PublicLibrary({banks,total=banks.length,page=1,pageSize=24,filters={},contentLocale='zh-CN',renderedLocale}:{banks:PublicBank[];total?:number;page?:number;pageSize?:number;filters?:CatalogFilters;contentLocale?:Locale;renderedLocale?:Locale}){
 const uiText = useUiText();

 const {q='',subject='',stage=''}=filters;
 useEffect(()=>{
  const key=`sushua:explore-scroll:${window.location.search}`;
  let frame=0;
  try{const saved=Number(sessionStorage.getItem(key));if(Number.isFinite(saved)&&saved>0)frame=requestAnimationFrame(()=>window.scrollTo(0,saved));}catch{}
  const save=()=>{try{sessionStorage.setItem(key,String(window.scrollY));}catch{}};
  window.addEventListener('pagehide',save);window.addEventListener('scroll',save,{passive:true});
  return()=>{cancelAnimationFrame(frame);window.removeEventListener('pagehide',save);window.removeEventListener('scroll',save);};
 },[q,subject,stage,page]);
 if(renderedLocale&&renderedLocale!==uiText.locale)return <main className="study-shell explore-page" aria-busy="true"><header className="study-heading"><h1>{uiText("题库")}</h1></header><p role="status">{uiText("正在加载")}…</p></main>;
 const filtered=!!(q||subject||stage);
 const href=(next:number)=>{const params=new URLSearchParams();if(q)params.set('q',q);if(subject)params.set('subject',subject);if(stage)params.set('stage',stage);params.set('page',String(next));params.set('pageSize',String(pageSize));return `/explore?${params}`;};
 return <main className="study-shell explore-page"><header className="study-heading"><h1>{uiText("题库")}</h1></header>
  <form action="/explore" method="get" className="explore-filters" key={`${q}:${subject}:${stage}`}>
   <label className="search-input explore-search"><Icon name="search"/><span className="sr-only">{uiText("搜索公开题库")}</span><input name="q" type="search" defaultValue={q} maxLength={120} placeholder={uiText("搜索题库名称或知识点")}/></label>
   <CatalogSelect name="subject" label={uiText("学科分类")} placeholder={uiText("全部学科")} options={SUBJECTS} defaultValue={subject}/>
   <CatalogSelect name="stage" label={uiText("学习阶段")} placeholder={uiText("全部阶段")} options={STAGES} defaultValue={stage}/>
   <button className="study-button" type="submit">{uiText("查找题库")}</button>
  </form>
  <div className="explore-result-summary"><p>{uiText("共")} {total} {uiText("本公开题库")}</p>{filtered&&<Link href="/explore" className="study-text-link">{uiText("清除筛选")}</Link>}</div>
  {banks.length?<ul className="public-library">{banks.map(bank=><li key={bank.slug}>
    <div className="public-bank-heading"><Icon name="book"/><h2 className="public-bank-title">{publicBankDisplayTitle(bank)}</h2></div>
    {bank.catalogStatus==='ready'&&<div className="public-bank-tags" aria-label={uiText("题库标签")}>
     {bank.subjects?.map(s=><Badge variant="secondary" key={s}>{uiText(s)}</Badge>)}
     {bank.tags?.filter(t=>t!==BRAND_TAG&&!bank.subjects?.includes(t)).slice(0,2).map(t=><Badge variant="ghost" key={t}>{t}</Badge>)}
    </div>}
   <div className="public-bank-footer">
   <div className="public-bank-meta">
    {bank.contentLanguage==='unknown'&&<Badge variant="outline">{uiText("内容语言未知")}</Badge>}
    {bank.contentLanguage&&bank.contentLanguage!=='unknown'&&bank.contentLanguage!==contentLocale&&<Badge variant="outline">{localeLabels[bank.contentLanguage]}</Badge>}
    <p className="public-bank-stage">{bank.catalogStatus==='ready'?stageLabel(bank,uiText):<>{uiText("分类待补齐")}{bank.catalogStatus==='running'?uiText(" · 正在整理"):''}</>}</p>
    <p className="public-bank-count">{bank.question_count===undefined?uiText("题目数量待更新"):<><strong>{bank.question_count}</strong> {uiText("道题")}</>}</p>
   </div>
    <Button asChild variant="outline" className="public-bank-action"><Link href={`/b/${encodeURIComponent(bank.slug)}`}>{uiText("开始练习")}<ArrowRight data-icon="inline-end"/></Link></Button>
   </div>
  </li>)}</ul>:<EmptyState title={filtered||page>1?uiText("没有找到匹配的题库"):uiText("还没有公开题库")} description={filtered?uiText("试试其他学科、阶段或关键词。"):page>1?uiText("这一页暂无题库，可以返回第一页。"):uiText("可以先导入自己的题库。")}>
   {filtered?<Link href="/explore" className="study-button">{uiText("清除筛选")}</Link>:page>1?<Link href={href(1)} className="study-button">{uiText("返回第一页")}</Link>:<Link href="/upload?mode=questions" className="study-button">{uiText("导入题库")}</Link>}
  </EmptyState>}
  {(total>pageSize||page>1)&&<nav className="explore-pagination" aria-label={uiText("题库分页")}>{page>1?<Link href={href(page-1)} rel="prev" className="study-outline-button">{uiText("上一页")}</Link>:<span/>}<span>{uiText("第")}{page} {uiText("页 / 共")}{Math.max(1,Math.ceil(total/pageSize))} {uiText("页")}</span>{page*pageSize<total?<Link href={href(page+1)} rel="next" className="study-outline-button">{uiText("下一页")}</Link>:<span/>}</nav>}
 </main>;
}
