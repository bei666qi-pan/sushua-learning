'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useCallback,useEffect,useRef,useState} from 'react';
import {useResumableRead} from '@/hooks/use-resumable-read';
import type {ReviewSummary} from './review-summary';

export type ReviewGroup='flashcards'|'wrong'|'plans';
export function useReviewSummary(courseId?:string){
 const [data,setData]=useState<ReviewSummary|null>(null),[retrying,setRetrying]=useState<ReviewGroup|null>(null);
 const group=useRef<ReviewGroup|undefined>(undefined);
 const read=useCallback(async(signal:AbortSignal)=>{
  const selected=group.current;
  const response=await fetch('/api/v1/review-summary',{signal,cache:'no-store',credentials:'same-origin'});
  const body=await response.json();
  if(!response.ok)throw Error(body.error?.message??'复习内容暂时无法读取');
  return {data:body.data as ReviewSummary,group:selected};
 },[]);
 const receive=useCallback((result:{data:ReviewSummary;group?:ReviewGroup})=>{
  setData(previous=>result.group&&previous?{...previous,[result.group]:result.data[result.group]}:result.data);
 },[]);
 const state=useResumableRead(read,receive);
 const {reload}=state;
 const retry=useCallback(async(selected?:ReviewGroup)=>{
  group.current=selected;setRetrying(selected??null);
  try{await reload();}finally{group.current=undefined;setRetrying(null);}
 },[reload]);
 useEffect(()=>{
  const changed=(event:Event)=>{if(!courseId||(event as CustomEvent<{workspaceId:string}>).detail?.workspaceId===courseId)void reload();};
  window.addEventListener('sushua:review-changed',changed);
  return()=>window.removeEventListener('sushua:review-changed',changed);
 },[courseId,reload]);
 return {data,retrying,retry,...state};
}
