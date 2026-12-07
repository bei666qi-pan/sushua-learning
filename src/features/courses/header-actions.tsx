'use client';
import React,{createContext,useContext,useEffect} from 'react';
import {createPortal} from 'react-dom';

export type CourseQuestionAssistantControl={open:boolean;onClick:()=>void;inline?:boolean};
export const CourseQuestionAssistantContext=createContext<{
 onChange:React.Dispatch<React.SetStateAction<CourseQuestionAssistantControl|null>>;
 triggerRef:React.RefObject<HTMLButtonElement|null>;
}|null>(null);

/** Pages retain assistant state and focus; the shell owns the only global position. */
export const CourseHeaderActionsContext=createContext<{
 target:HTMLElement|null;
 setFocused:(focused:boolean)=>void;
}>({target:null,setFocused:()=>{}});

export function CourseHeaderActions({children}:{children:React.ReactNode}){
 const {target,setFocused}=useContext(CourseHeaderActionsContext);
 useEffect(()=>{setFocused(true);return()=>setFocused(false);},[setFocused]);
 return target?createPortal(children,target):children;
}
