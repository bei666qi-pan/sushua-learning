'use client';
import {useEffect,useState} from 'react';
import dynamic from 'next/dynamic';
import type {VisualOpen} from './events';
const VisualPanel=dynamic(()=>import('./panel').then(m=>m.VisualPanel),{ssr:false});
export function LearningVisualListener(){
 const [request,setRequest]=useState<VisualOpen>();
 useEffect(()=>{const open=(event:Event)=>setRequest((event as CustomEvent<VisualOpen>).detail);window.addEventListener('sushua:learning-visual',open);return()=>window.removeEventListener('sushua:learning-visual',open);},[]);
 return request?<VisualPanel key={JSON.stringify(request.target)} {...request} onClose={()=>setRequest(undefined)}/>:null;
}
