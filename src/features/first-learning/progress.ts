'use client';
import {useEffect,useState} from 'react';
import {SAMPLE_VERSION} from './sample';
const changed='sushua:starter-changed';
const key=(learnerId:string)=>`sushua:starter:${learnerId}:${SAMPLE_VERSION}`;
export function readSampleCompleted(storage:Pick<Storage,'getItem'>,learnerId:string){
 try{return storage.getItem(key(learnerId))==='completed';}catch{return false;}
}
export function completeSample(learnerId?:string){
 if(!learnerId)return;
 try{localStorage.setItem(key(learnerId),'completed');window.dispatchEvent(new Event(changed));}catch{/* The public sample remains usable without browser storage. */}
}
export function useSampleCompleted(learnerId?:string){
 const [state,setState]=useState<{learnerId?:string;completed:boolean}>({completed:false});
 useEffect(()=>{
  const read=()=>setState({learnerId,completed:!!learnerId&&readSampleCompleted(localStorage,learnerId)});
  read();window.addEventListener(changed,read);window.addEventListener('storage',read);window.addEventListener('pageshow',read);
  return()=>{window.removeEventListener(changed,read);window.removeEventListener('storage',read);window.removeEventListener('pageshow',read);};
 },[learnerId]);
 return state.learnerId===learnerId&&state.completed;
}
