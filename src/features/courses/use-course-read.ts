'use client';
import {useCallback,useEffect,useState} from 'react';
import {useResumableRead} from '@/hooks/use-resumable-read';
import {readCourse} from './client';
import type {CourseDetail} from './model';

const processing=new Set(['uploading','scan_pending','parsing','pending','processing','waiting','queued','running','subtitles','transcribing','notes','active','finishing']);
type WorkState={jobs:readonly {state:string}[];documents:readonly {status:string}[];materials?:readonly {status:string}[]};
export function courseNeedsRefresh(course:WorkState|undefined){
 return !!course&&(course.jobs.some(job=>job.state==='queued'||job.state==='running')||(course.materials??course.documents).some(item=>processing.has(item.status)));
}

/** Stable courses refresh on return or explicit changes; only unfinished work polls. */
export function useCourseRead(courseId:string){
 const [value,setValue]=useState<CourseDetail>();
 const read=useCallback((signal:AbortSignal)=>readCourse<CourseDetail>(courseId,signal),[courseId]);
 const state=useResumableRead(read,setValue);
 const {error,refresh}=state;
 useEffect(()=>{const changed=()=>void refresh();const events=['classroom-library-changed','sushua:review-changed','study-library-changed','sushua:energy-resumed'];for(const event of events)window.addEventListener(event,changed);return()=>{for(const event of events)window.removeEventListener(event,changed);};},[refresh]);
 const course=value?.id===courseId?value:undefined;
 const pending=courseNeedsRefresh(course);
 useEffect(()=>{
  if(!pending||error)return;
  const timer=setInterval(()=>{void refresh();},6000);
  return()=>clearInterval(timer);
 },[pending,error,refresh]);
 return {course,...state};
}
