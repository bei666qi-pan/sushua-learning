'use client';
import {useUiText} from '@/i18n/text';

import React from 'react';
import {Button} from '@/components/ui/button';
import {TeacherFace} from '@/features/tutoring/teacher-face';

export function LearningAssistantTrigger({open,onClick,buttonRef,inline=false}:{open:boolean;onClick:()=>void;buttonRef?:React.Ref<HTMLButtonElement>;inline?:boolean}){
 const uiText = useUiText();

 return <Button ref={buttonRef} className="v2-assistant-trigger" variant="ghost" aria-haspopup={inline?undefined:'dialog'} aria-expanded={inline?undefined:open} onClick={onClick}><TeacherFace size={20} alt={uiText("小团子")}/>{uiText("学习助手")}</Button>;
}
