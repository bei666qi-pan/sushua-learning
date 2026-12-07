import {v7 as uuidv7} from 'uuid';
import {initialPosition,normalizeJudge,type StudyAnswer,type StudyPosition,type StudyQuestionData} from './study-model';
export type BankProgress={version:2;roundId:string;position:StudyPosition;answers:Record<string,StudyAnswer>;completed:boolean};
export const bankProgressKey=(identity:string,slug:string)=>`sushua:prog:v3:${encodeURIComponent(identity)}:${encodeURIComponent(slug)}`;
export const hasBankProgress=(value:BankProgress)=>value.completed||Object.keys(value.answers).length>0||value.position.index>0;
export function restoreBankProgress(raw:unknown,questions:StudyQuestionData[]):BankProgress{
 const fresh:BankProgress={version:2,roundId:uuidv7(),position:{...initialPosition,order:questions.map(q=>q.versionId)},answers:{},completed:false};
 if(!raw||typeof raw!=='object')return fresh;const old=raw as Record<string,unknown>;
 if(old.version===2&&typeof old.roundId==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(old.roundId)&&old.position&&typeof old.position==='object'){
  const pos=old.position as StudyPosition;if(!Number.isSafeInteger(pos.index)||pos.index<0||!Array.isArray(pos.order)||!Array.isArray(pos.wrongRound))return fresh;
  const answers:Record<string,StudyAnswer>={};if(old.answers&&typeof old.answers==='object')for(const q of questions){const a=(old.answers as Record<string,StudyAnswer>)[q.versionId];if(a&&Array.isArray(a.selected)&&a.selected.every(x=>typeof x==='string')&&['correct','incorrect','partial','ungraded'].includes(a.correctness??''))answers[q.versionId]=a;}
  return {version:2,roundId:old.roundId,position:{...initialPosition,...pos},answers,completed:old.completed===true};
 }
 if(old.answers&&typeof old.answers==='object')for(const q of questions){const a=(old.answers as Record<string,{sel?:unknown;correct?:unknown}>)[q.id];if(a&&typeof a.sel==='string'){fresh.answers[q.versionId]={selected:['single','multiple'].includes(q.type)?a.sel.split(''):q.type==='judge'?[normalizeJudge(a.sel)]:[a.sel],correctness:a.correct===true?'correct':a.correct===false?'incorrect':'ungraded'};}}
 fresh.position={...fresh.position,shuffle:old.shuffle===true,order:Array.isArray(old.order)?old.order.map(String):fresh.position.order,index:Number.isSafeInteger(old.idx)&&Number(old.idx)>=0?Number(old.idx):0,wrongOnly:old.onlyWrong===true,wrongRound:Array.isArray(old.wrongRound)?old.wrongRound.map(String):Array.isArray(old.wrong)?old.wrong.map(String):[]};
 return fresh;
}
