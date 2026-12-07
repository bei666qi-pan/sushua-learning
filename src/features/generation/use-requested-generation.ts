import {useEffect,useRef} from 'react';

/** Only consumes an explicit click carried through lazy loading, once per entry. */
export function useRequestedGeneration(requested:boolean,ready:boolean,blocked:boolean,onStart:()=>Promise<void>){
 const consumed=useRef(false),start=useRef(onStart);
 useEffect(()=>{start.current=onStart;});
 useEffect(()=>{
  if(!requested||!ready||consumed.current)return;
  consumed.current=true;
  if(!blocked)void start.current();
 },[requested,ready,blocked]);
}
