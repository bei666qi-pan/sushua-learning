import type {TutorMode} from './contracts';
import {isJobWaitingForCapacity} from '../capacity/job-status';
const stages={reading:'正在阅读相关资料',generating:'正在整理讲解',solving:'正在检查练习答案',reviewing:'正在核对原文依据',saving:'正在保存结果'} as const;
export function tutorProgress(mode:TutorMode,state:string,progress:unknown){
 if(state==='queued')return {stage:'queued',label:'即将开始'};
 if(state==='cancel_requested')return {stage:'stopping',label:'正在停止'};
 if(state!=='running')return null;
 const code=progress&&typeof progress==='object'&&'messageCode' in progress?progress.messageCode:null;
 if(isJobWaitingForCapacity(state,progress))return {stage:'capacity',label:'已排队，空闲后自动继续'};
 const stage=typeof code==='string'&&code.startsWith('tutor_')?code.slice(6):'';
 if(Object.hasOwn(stages,stage)&&!(mode==='hint'&&['reviewing','solving'].includes(stage))&&!(stage==='solving'&&!['drill','check'].includes(mode))){
  return {stage,label:stage==='generating'?(mode==='hint'?'正在准备提示':['drill','check'].includes(mode)?'正在编写随堂练习':stages.generating):stages[stage as keyof typeof stages]};
 }
 return {stage:'waiting',label:'正在处理'};
}
