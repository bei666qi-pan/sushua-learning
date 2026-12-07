'use client';
import React from 'react';
import {useTranslations} from 'next-intl';
import {messageKey,useUiText} from '@/i18n/text';

export function HomePositioning(){
 const translate=useTranslations('ui'),uiText=useUiText();
 return <div className="home-positioning">
  <h1>{translate.rich(messageKey('大学生的 <platform>AI 学习平台</platform>'),{platform:children=><span className="home-positioning-accent">{children}</span>})}</h1>
  <p className="home-positioning-subtitle">{uiText('上课记重点，考前刷考点')}</p>
 </div>;
}
