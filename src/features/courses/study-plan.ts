import type {StudyTask} from './model';
export type StudyTarget={kind:'card'|'question'|'document'|'note'|'retest';id:string};
export type StudyCandidate=Pick<StudyTask,'id'|'title'|'kind'|'minutes'|'target'|'reason'>;
export type DailyArrangement={schemaVersion:2;examDate?:string;dailyMinutes:number;tasks:StudyTask[];backlog:StudyTask[];overflow:number};
export function taskHref(courseId:string,task:Pick<StudyTask,'id'>){return `/courses/${encodeURIComponent(courseId)}?tab=plan&task=${encodeURIComponent(task.id)}`;}
export function canManuallyComplete(task:StudyTask){return !task.target||['document','note'].includes(task.target.kind);}
export function arrangeStudyTasks(input:{today:string;examDate?:string;dailyMinutes:number;candidates:StudyCandidate[];previous?:StudyTask[]}):DailyArrangement{
 const valid=(d:string)=>/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
 if(!valid(input.today)||(input.examDate&&(!valid(input.examDate)||input.examDate<input.today))||!Number.isInteger(input.dailyMinutes)||input.dailyMinutes<15||input.dailyMinutes>240)throw Error('invalid_plan');
 const previous=input.previous??[],completed=previous.filter(t=>t.completed),done=new Set(completed.map(t=>t.id));
 const candidates=new Map(input.candidates.map(t=>[t.id,t]));
 const pending=previous.filter(t=>!t.completed&&!t.unavailable&&(!t.target||candidates.has(t.id)||t.startedAt));
 for(const c of input.candidates)if(!done.has(c.id)&&!pending.some(t=>t.id===c.id))pending.push({...c,date:input.today,completed:false,progress:0,targetCount:1});
 const rank={review:0,practice:1,learn:2};pending.sort((a,b)=>rank[a.kind]-rank[b.kind]);
 const days=input.examDate?Math.min(366,Math.floor((Date.parse(input.examDate)-Date.parse(input.today))/86400000)+1):7;
 const tasks=[...completed],backlog:StudyTask[]=[];let day=0,used=0;
 const date=()=>new Date(Date.parse(input.today)+day*86400000).toISOString().slice(0,10);
 used=completed.filter(t=>t.date===date()).reduce((n,t)=>n+t.minutes,0);
 for(const task of pending){while(day<days&&used+task.minutes>input.dailyMinutes){day++;used=completed.filter(t=>t.date===date()).reduce((n,t)=>n+t.minutes,0);}if(day>=days){backlog.push({...task,date:''});continue;}tasks.push({...task,date:date()});used+=task.minutes;}
 return {schemaVersion:2,examDate:input.examDate,dailyMinutes:input.dailyMinutes,tasks,backlog,overflow:backlog.length};
}
