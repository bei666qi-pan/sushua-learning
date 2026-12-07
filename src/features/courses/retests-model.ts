import type {JobEnvelope} from '@sushua/job-contracts';
import {publicTutorOutput,type TutorDrill,type TutorSource} from '@/features/tutoring/contracts';

export type CourseRetestState='scheduled'|'preparing'|'ready'|'complete'|'paused'|'failed';
export type CourseRetestItem={
 id:string;courseId:string;courseTitle?:string;classroomId?:string;questionVersionId:string;attemptId:string;originResponseId:string;
 stem:string;dueAt:string;state:CourseRetestState;startedAt:string|null;completedAt:string|null;
 selectedAnswer:string|null;correct:boolean|null;error:string|null;
};
export type CourseRetestDrill=Omit<TutorDrill,'answer'|'explanation'|'sourceIndices'>&Partial<Pick<TutorDrill,'answer'|'explanation'|'sourceIndices'>>;
export type CourseRetestTutorItem={id:string;mode:'check';state:string;progress?:unknown;error:string|null;output:CourseRetestDrill|null;selectedAnswer:string|null;correct:boolean|null;sources:TutorSource[]};
export type CourseRetestView={item:CourseRetestItem;tutorItem?:CourseRetestTutorItem;sources:TutorSource[];jobs:JobEnvelope[]};
export type CourseRetestList={items:CourseRetestItem[];dueCount:number;backlogCount:number};
export const COURSE_RETEST_DAILY_LIMIT=3;
export function courseRetestDueAt(answeredAt:string|Date){return new Date(new Date(answeredAt).getTime()+86400000).toISOString();}
export function courseRetestDay(now=new Date()){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);}
export function selectCourseRetests<T extends {id:string;state:CourseRetestState;dueAt:string;startedAt:string|null}>(rows:T[],now:Date,startedToday:number){
 const due=rows.filter(r=>r.state==='scheduled'&&new Date(r.dueAt).getTime()<=now.getTime());
 const items=due.slice(0,Math.max(0,COURSE_RETEST_DAILY_LIMIT-startedToday));
 return {items,dueCount:due.length,backlogCount:Math.max(0,due.length-items.length)};
}
export function publicCourseRetestTutor(raw:{id:string;state:string;output?:unknown;sources?:unknown[];selectedAnswer?:string|null;correct?:boolean|null;error?:string|null;progress?:unknown}):CourseRetestTutorItem{
 const selectedAnswer=raw.selectedAnswer??null,answered=selectedAnswer!==null;
 const drill=raw.output&&typeof raw.output==='object'&&'kind' in raw.output&&raw.output.kind==='drill'?publicTutorOutput(raw.output,answered) as CourseRetestDrill:null;
 return {id:raw.id,mode:'check',state:raw.state,progress:raw.progress,error:raw.error??null,output:drill,selectedAnswer,correct:answered?raw.correct??null:null,sources:answered?(raw.sources??[]) as TutorSource[]:[]};
}
