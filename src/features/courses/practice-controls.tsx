'use client';
import {useUiText} from '@/i18n/text';


import {useRef,useState} from 'react';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {Button} from '@/components/ui/button';
import {Select,SelectContent,SelectGroup,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {CourseNavigationLink as Link} from './navigation-link';

type Props={
 courseId:string;
 mode:'practice'|'exam';
 onModeChange(mode:'practice'|'exam'):void;
 selected:string;
 onSelect(value:string):void;
 documents:readonly {id:string;versionId:string;title:string}[];
 scoped?:boolean;
};

export function CoursePracticeControls({courseId,mode,onModeChange,selected,onSelect,documents,scoped=false}:Props){
 const uiText = useUiText();

 const [open,setOpen]=useState(false),[range,setRange]=useState(selected);
 const opener=useRef<HTMLElement|null>(null);
 return <>
  <button type="button" onClick={()=>onModeChange(mode==='exam'?'practice':'exam')}>{mode==='exam'?uiText("切换到做题"):uiText("模考")}</button>
  <button type="button" onClick={event=>{opener.current=event.currentTarget.closest('details')?.querySelector('summary')??event.currentTarget;setRange(selected);setOpen(true);}}>{uiText("练习设置")}</button>
  <Dialog open={open} onOpenChange={setOpen}>
   <DialogContent onClick={event=>event.stopPropagation()} onKeyDown={event=>event.stopPropagation()} className="v2-practice-settings-dialog" onCloseAutoFocus={event=>{event.preventDefault();if(opener.current?.isConnected)opener.current.focus();}}>
    <DialogHeader><DialogTitle>{uiText("练习设置")}</DialogTitle><DialogDescription className="sr-only">{uiText("选择题目范围或管理课程题目。")}</DialogDescription></DialogHeader>
    <label className="grid gap-2 text-sm"><span>{uiText("题目范围")}</span><Select value={range||'all'} onValueChange={value=>setRange(value==='all'?'':value)}>
     <SelectTrigger aria-label={uiText("练习资料范围")}><SelectValue/></SelectTrigger>
     <SelectContent><SelectGroup>{!scoped&&<SelectItem value="all">{uiText("全部课程题目")}</SelectItem>}{documents.map(d=><SelectItem key={d.id} value={d.versionId}>{d.title}</SelectItem>)}</SelectGroup></SelectContent>
    </Select></label>
    <div className="v2-practice-management">
     <Button variant="ghost" asChild><Link href={`/wrong-questions/${courseId}`}>{uiText("错题巩固")}</Link></Button>
     <Button variant="ghost" asChild><Link href={`/learn/${courseId}${range?'?document='+encodeURIComponent(range):''}`}>{uiText("继续出题")}</Link></Button>
     <Button variant="ghost" asChild><Link href={`/question-management/${courseId}`}>{uiText("管理题目")}</Link></Button>
    </div>
    <div className="flex justify-end gap-2"><Button variant="outline" onClick={()=>setOpen(false)}>{uiText("取消")}</Button><Button onClick={()=>{setOpen(false);if(range!==selected)onSelect(range);}}>{uiText("完成")}</Button></div>
   </DialogContent>
  </Dialog>
 </>;
}
