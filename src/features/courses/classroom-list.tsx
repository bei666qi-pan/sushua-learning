'use client';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {ArrowRight,BookOpen} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {useResumableRead} from '@/hooks/use-resumable-read';
import {classroomRequest} from './classroom-client';
import type {ClassroomRecord} from './classroom-model';
import {timeLabel} from './progressive-model';

export function useClassroomListing({courseId,unassigned=false,excludeIds=[],keyword='',archiveFilter}:{courseId?:string;unassigned?:boolean;excludeIds?:string[];keyword?:string;archiveFilter?:boolean}){
 const [items,setItems]=useState<ClassroomRecord[]>([]),[moreError,setMoreError]=useState(''),[cursor,setCursor]=useState<string>(),[loaded,setLoaded]=useState(false);
 useEffect(()=>{setLoaded(false);},[keyword,courseId,unassigned]);
 const query='?course='+(unassigned?'unassigned':courseId??'unassigned')+(keyword.trim()?'&q='+encodeURIComponent(keyword.trim()):'');
 const read=useCallback((signal:AbortSignal)=>classroomRequest<{items:ClassroomRecord[];nextCursor?:string}>(query,undefined,undefined,signal).catch(()=>{throw Error('课堂记录暂时无法读取，请重试。');}),[query]);
 const {error:readError,reload}=useResumableRead(read,result=>{setItems(result.items);setCursor(result.nextCursor);setMoreError('');setLoaded(true);});
 const error=moreError||readError;
 useEffect(()=>{window.addEventListener('classroom-library-changed',reload);return()=>window.removeEventListener('classroom-library-changed',reload);},[reload]);
 const visible=items.filter(r=>!excludeIds.includes(r.id)&&(archiveFilter===undefined?!r.lessonArchived:!!r.lessonArchived===archiveFilter));
 const loadMore=()=>cursor?classroomRequest<{items:ClassroomRecord[];nextCursor?:string}>(query+'&cursor='+cursor).then(result=>{setItems(old=>[...old,...result.items]);setCursor(result.nextCursor);}).catch(()=>setMoreError('暂时无法读取更多课堂。')):Promise.resolve();
 return {visible,error,cursor,loaded,reload,loadMore};
}

export function ClassroomList({courseId,unassigned=false,excludeIds=[],keyword='',onCount}:{courseId?:string;unassigned?:boolean;excludeIds?:string[];keyword?:string;onCount?:(count:number|undefined)=>void}){
 const uiText = useUiText();

 const {visible,error,cursor,loaded,reload,loadMore}=useClassroomListing({courseId,unassigned,excludeIds,keyword});
 const countRef=useRef(onCount);countRef.current=onCount;
 useEffect(()=>{countRef.current?.(loaded&&!error&&(!cursor||visible.length>0)?visible.length:undefined);},[loaded,error,cursor,visible.length]);
 if(!visible.length&&!error&&!cursor)return null;
 return <section className="classroom-record-list" aria-label={unassigned?uiText("未归类课堂"):uiText("课堂记录")}><h2>{unassigned?uiText("未归类课堂"):uiText("课堂记录")}</h2>{error&&<p role="status">{uiText.error(error)}<Button variant="ghost" onClick={reload}>{uiText("重试")}</Button></p>}{visible.map(r=><div className="course-folder-classroom-row" key={r.id}><Link className="v2-resume-row" href={`/classroom/${r.id}${courseId?'?from=course':unassigned?'?from=library':''}`}><BookOpen size={20}/><div><h3>{r.title}</h3><p>{r.durationMs>0&&`${timeLabel(r.durationMs)} · `}{r.state==='active'?uiText("待完成同步"):r.state==='finishing'?uiText("正在整理"):r.state==='partial'?uiText("课堂记录"):r.state==='cancelled'?uiText("已停止整理"):r.state==='complete'?uiText("笔记已就绪"):uiText("尚未整理完成")}</p></div><ArrowRight size={18}/></Link></div>)}{cursor&&<Button variant="ghost" onClick={()=>void loadMore()}>{uiText("更多课堂")}</Button>}</section>;
}
