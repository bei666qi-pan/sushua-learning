'use client';
import React,{useEffect,useRef,useState} from 'react';

/** Keep a visited reader local to this content; never preload an unvisited view. */
export function RetainedCourseView({active,children}:{active:boolean;children:React.ReactNode}){
 const [visited,setVisited]=useState(active),element=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(active)setVisited(true);else element.current?.querySelectorAll<HTMLMediaElement>('audio,video').forEach(media=>media.pause());},[active]);
 return active||visited?<div ref={element} className="retained-course-view" hidden={!active} inert={!active}>{children}</div>:null;
}
