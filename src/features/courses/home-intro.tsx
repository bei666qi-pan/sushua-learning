'use client';
import {useUiText} from '@/i18n/text';

import React from 'react';
import {Mic,Upload} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {NavigationLink} from '@/components/study/navigation-link';
import {HomePositioning} from './home-positioning';

export function HomeLearningIntro({active}:{active:boolean}){
 const uiText = useUiText();

 return <header className={`learning-home-intro ${active?'is-returning':''}`}>{active?<h1>{uiText("今日学习")}</h1>:<HomePositioning/>}<div className="home-start-actions"><Button variant="default" asChild><NavigationLink href="/classroom"><Mic data-icon="inline-start"/>{uiText("开始上课")}</NavigationLink></Button><Button className="home-import-action" variant="outline" asChild><NavigationLink href="/upload?mode=material&action=add&returnTo=%2Fhome"><Upload data-icon="inline-start"/>{uiText("导入资料")}</NavigationLink></Button></div></header>;
}
