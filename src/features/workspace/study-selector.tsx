'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect} from 'react';
import Link from 'next/link';
import {useRouter} from 'next/navigation';
import {EmptyState} from '@/components/study/primitives';
import {useStudyLibrary} from './use-study-library';
import {studyDestination,type StudyIntent} from './navigation';
const titles={reviews:'闪卡复习',wrong:'错题重练',practice:'进入练习',cards:'卡组管理'};
export function StudySelector({intent,enabled}:{intent:StudyIntent;enabled:boolean}){
 const uiText = useUiText();

 const {items,loading,error,reload}=useStudyLibrary(enabled);const router=useRouter();
 useEffect(()=>{if(enabled&&!loading&&!error&&items.length===1)router.replace(studyDestination(intent,items[0].id));},[enabled,loading,error,items,intent,router]);
 return <div className="study-shell study-selector"><Link href="/" className="study-text-link">{uiText("返回学习首页")}</Link><header className="study-heading"><div><h1>{titles[intent]}</h1><p>{uiText("选择这次要学习的内容。")}</p></div></header>{!enabled?<EmptyState title={uiText("这项学习服务暂未开放")}><Link href="/" className="study-text-link">{uiText("返回首页")}</Link></EmptyState>:loading?<p role="status">{uiText("正在读取学习记录…")}</p>:error?<EmptyState error title={uiText("学习记录暂时无法读取")} description={uiText.error(error)}><button onClick={reload} className="study-outline-button">{uiText("重新加载")}</button></EmptyState>:items.length===0?<EmptyState title={uiText("还没有学习资料")} description={uiText("上传资料后，即可开始学习。")}><Link href="/upload" className="study-button">{uiText("上传第一份资料")}</Link></EmptyState>:<ul className="study-workspace-list">{items.map(item=><li key={item.id}><h2>{item.title}</h2><Link className="study-text-link" href={studyDestination(intent,item.id)}>{titles[intent]} <span aria-hidden>↗</span></Link></li>)}</ul>}</div>;
}
