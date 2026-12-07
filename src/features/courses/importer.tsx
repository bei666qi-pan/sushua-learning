'use client';
import {useEffect} from 'react';
import {useRouter} from 'next/navigation';
import {importHref} from '../uploads/import-session';
/** Compatibility for callers outside the course space; all imports use the shared page. */
export function CourseImporter({courseId,open}:{courseId:string;open:boolean;onOpenChange:(open:boolean)=>void;onImported:()=>void}){
 const router=useRouter();useEffect(()=>{if(open)router.push(importHref({workspace:courseId,returnTo:`/courses/${courseId}?tab=materials`}));},[open,courseId,router]);return null;
}
