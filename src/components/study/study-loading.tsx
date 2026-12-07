'use client';
import React from 'react';
import {useUiText} from '@/i18n/text';
import {StudyBackLink} from './app-shell';
import {StudyMascot} from './study-mascot';

/** Same shell through route navigation and data fetching; never delays ready content. */
export function StudyLoading({page=false}:{page?:boolean}){
 const uiText=useUiText();
 const title=uiText(page?'正在打开页面':'正在打开练习');
 const message=uiText(page?'页面内容马上显示。':'题目载入后会直接显示。');
 const mascotMessage=uiText(page?'小团子正在准备页面':'小团子正在准备题目');
 return <main className="legacy-quiz study-loading" aria-busy="true">
  <StudyBackLink>{uiText('返回学习记录')}</StudyBackLink>
  <div className="study-loading-stage" role="status">
   <div className="study-loading-visual" aria-hidden="true"><StudyMascot/></div>
   <div className="study-loading-copy"><p className="study-loading-eyebrow">{mascotMessage}<span aria-hidden="true">…</span></p><h1>{title}</h1><p>{message}</p></div>
   <div className="study-loading-card" aria-hidden="true"><div className="study-loading-card-top"><span/><i/></div><b/><b/><b className="short"/></div>
  </div>
 </main>;
}
