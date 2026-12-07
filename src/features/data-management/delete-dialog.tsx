'use client';
import {useUiText} from '@/i18n/text';

import React,{useRef,useState} from 'react';import Link from 'next/link';
import {Button} from '@/components/ui/button';import {Input} from '@/components/ui/input';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {Field,FieldLabel,FieldGroup} from '@/components/ui/field';
import {CourseError} from '@/features/courses/common';import {submitDataOperation} from './client';
const deletePhrase:Record<string,string>={'zh-CN':'清空学习数据','zh-Hant':'清空學習資料',en:'DELETE LEARNING DATA',ja:'学習データを削除',ko:'학습 데이터 삭제',es:'BORRAR DATOS DE APRENDIZAJE'};
export function DeleteDataDialog({course,open,onOpenChange,onSubmitted}:{course?:{id:string;title:string};open:boolean;onOpenChange:(open:boolean)=>void;onSubmitted:(id:string)=>void}){
 const uiText = useUiText();

 const [confirmation,setConfirmation]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');const pending=useRef<string|null>(null),submitting=useRef(false);
 const expected=course?.title??(deletePhrase[uiText.locale]??deletePhrase.en);
 async function submit(e:React.FormEvent){e.preventDefault();if(confirmation!==expected||submitting.current)return;submitting.current=true;setBusy(true);setError('');pending.current??=crypto.randomUUID();
  try{const result=await submitDataOperation({kind:'delete',scope:course?'selected':'all',courseIds:course?[course.id]:[],confirmation:course?confirmation:'清空学习数据'},pending.current);window.dispatchEvent(new Event('study-library-changed'));window.dispatchEvent(new Event('learning-data-changed'));onSubmitted(result.id);onOpenChange(false);}
  catch(e){setError((e as Error).message);}finally{submitting.current=false;setBusy(false);}
 }
 return <Dialog open={open} onOpenChange={value=>{if(!busy)onOpenChange(value);}}><DialogContent><DialogHeader><DialogTitle>{course?uiText("删除课程"):uiText("清空学习数据")}</DialogTitle><DialogDescription>{course?uiText("将删除“{v0}”及其学习记录。", {v0: String(course.title)}):uiText("将清空当前身份的课程、笔记、练习、闪卡、复习、批注和学习对话，包括已归档课程。")}</DialogDescription></DialogHeader>
 <p>{uiText("此操作不可撤销。处理中的学习任务会停止，资料和录音会一并清理。共享内容仍为其他使用者保留。登录账号、认证信息和反馈等运营记录会保留。")}</p>
 <Button variant="outline" asChild><Link href={`/account/data${course?'?course='+course.id:''}`} onClick={()=>onOpenChange(false)}>{uiText("先导出数据")}</Link></Button>
 <form onSubmit={submit}><FieldGroup><Field><FieldLabel htmlFor="delete-confirmation">{uiText("请输入「")}{expected}{uiText("」确认")}</FieldLabel><Input id="delete-confirmation" autoComplete="off" value={confirmation} onChange={e=>setConfirmation(e.target.value)} disabled={busy}/></Field><CourseError message={uiText.error(error)}/><div className="v2-actions"><Button type="button" variant="outline" disabled={busy} onClick={()=>onOpenChange(false)}>{uiText("取消")}</Button><Button type="submit" variant="destructive" disabled={busy||confirmation!==expected}>{busy?uiText("正在提交…"):uiText("确认删除")}</Button></div></FieldGroup></form>
 </DialogContent></Dialog>;
}
