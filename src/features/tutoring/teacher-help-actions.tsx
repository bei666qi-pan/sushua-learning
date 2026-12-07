'use client';
import {useUiText} from '@/i18n/text';

import React from 'react';
import Link from 'next/link';
import {ArrowRight} from 'lucide-react';
import {Button} from '@/components/ui/button';

// App destinations are owned here, never inferred from model-generated URLs.
const actions=[
 {label:'选择公开题库',href:'/explore'},
 {label:'开始上课',href:'/classroom'},
 {label:'导入资料',href:'/upload?mode=material&action=add&returnTo=%2Fhome'},
];

export function TeacherHelpActions({question}:{question?:string}){
 const uiText = useUiText();

 const text=question?.replace(/\s/g,'')??'';
 const onboarding=/(?:怎么|怎样|如何)(?:用|使用)速刷|速刷(?:要|应该)?(?:怎么|怎样|如何)(?:用|使用|学|开始|入门)|(?:第一次|刚开始)(?:用|使用)速刷/.test(text);
 if(!onboarding)return null;
 return <nav className="teacher-help-actions" aria-label={uiText("速刷学习入口")}>{actions.map(action=><Button key={action.href} variant="outline" asChild><Link href={action.href}>{action.label}<ArrowRight data-icon="inline-end" aria-hidden="true"/></Link></Button>)}</nav>;
}
