import {splitBankExplanation,type BankAttribution} from './bank-explanation';
import {normalizeTrueFalse as normalizeJudge} from './true-false';
export {normalizeJudge};
import type {Question} from '@/lib/types';
export type StudyQuestionData={id:string;versionId:string;type:string;stem:string;options:{value:string;label:string}[];answer:string[];chapter?:string;explanation?:string;attribution?:BankAttribution;gradingMode?:string;answerOrigin?:string;originalOrdinal?:number;hasOriginalFigures?:boolean;originalImageChoice?:boolean};
export type StudyAnswer={selected:string[];correctness?:string;revealed?:boolean;hintsUsed?:number};
export type StudyPosition={index:number;chapter:string;shuffle:boolean;order:string[];wrongOnly:boolean;wrongRound:string[];tab:'quiz'|'memo'|'wrong'|'search'};
export const initialPosition:StudyPosition={index:0,chapter:'',shuffle:false,order:[],wrongOnly:false,wrongRound:[],tab:'quiz'};
export function bankQuestion(q:Question):StudyQuestionData{const explanation=splitBankExplanation(q.explanation);return {id:String(q.id),versionId:String(q.id),type:q.type,stem:q.stem,options:q.options.map((label,i)=>({value:String.fromCharCode(65+i),label})),answer:['single','multiple'].includes(q.type)?q.answer.trim().toUpperCase().split(''):q.answer?[q.type==='judge'?normalizeJudge(q.answer,q.options):q.answer]:[],chapter:q.chapter,explanation:explanation.text,attribution:explanation.attribution};}
export function materialQuestion(value:unknown):StudyQuestionData|null{
 if(!value||typeof value!=='object')return null;const q=value as Record<string,unknown>;
 if(typeof q.id!=='string'||typeof q.version_id!=='string'||q.status!=='ready'||typeof q.stem!=='string')return null;
 const type=({single_choice:'single',multiple_choice:'multiple',true_false:'judge',fill_blank:'fill',short_answer:'short'} as Record<string,string>)[String(q.type)];if(!type)return null;
 const options=type==='judge'?[]:Array.isArray(q.options)?q.options.map((option,i)=>{
  if(typeof option==='string')return {value:String.fromCharCode(65+i),label:option};
  if(!option||typeof option!=='object'||typeof option.text!=='string'||(option.id&&option.key&&option.id!==option.key))return null;
  const value=option.id??option.key;return typeof value==='string'&&/^[A-Z]$/.test(value)?{value,label:option.text}:null;
 }):[];
 if(['single','multiple'].includes(type)&&(options.length<2||options.some(o=>!o)||new Set(options.map(o=>o?.value)).size!==options.length))return null;
 const rubric=q.rubric&&typeof q.rubric==='object'?q.rubric as Record<string,unknown>:{};
 return {id:q.id,versionId:q.version_id,type,stem:q.stem,...(Array.isArray(rubric.originalFigures)&&rubric.originalFigures.length?{hasOriginalFigures:true}:{}),...(rubric.originalImageChoice===true?{originalImageChoice:true}:{}),...(Number.isSafeInteger(rubric.originalOrdinal)&&Number(rubric.originalOrdinal)>=0?{originalOrdinal:Number(rubric.originalOrdinal)}:{}),gradingMode:['fill','short'].includes(type)?'self':typeof rubric.gradingMode==='string'?rubric.gradingMode:undefined,answerOrigin:typeof rubric.answerOrigin==='string'?rubric.answerOrigin:undefined,options:options as StudyQuestionData['options'],answer:Array.isArray(q.answer)?q.answer.filter((x):x is string=>typeof x==='string').map(x=>type==='judge'?normalizeJudge(x,q.options):x):[],chapter:typeof q.chapter==='string'?q.chapter:undefined,explanation:typeof q.explanation==='string'?q.explanation:undefined};
}
export async function loadAllQuestions<T>(read:(cursor?:string)=>Promise<{items:T[];nextCursor?:string}>,signal?:AbortSignal):Promise<T[]>{
 const all:T[]=[];const seen=new Set<string>();let cursor:string|undefined;
 do{signal?.throwIfAborted();const page=await read(cursor);signal?.throwIfAborted();if(!Array.isArray(page.items))throw Error('invalid_question_page');all.push(...page.items);cursor=page.nextCursor;if(cursor){if(seen.has(cursor)||!page.items.length)throw Error('invalid_question_pagination');seen.add(cursor);}}while(cursor);return all;
}
export function studyList(questions:StudyQuestionData[],position:StudyPosition){
 const order=new Map(position.order.map((id,i)=>[id,i]));
 const originalOrder=questions.length>0&&questions.every(q=>q.originalOrdinal!==undefined);
 return questions.filter(q=>(!position.chapter||q.chapter===position.chapter)&&(!position.wrongOnly||position.wrongRound.includes(q.versionId))).sort((a,b)=>position.shuffle?(order.get(a.versionId)??Infinity)-(order.get(b.versionId)??Infinity):originalOrder?a.originalOrdinal!-b.originalOrdinal!:0);
}
export function randomOrder(questions:StudyQuestionData[]){const ids=questions.map(q=>q.versionId);for(let i=ids.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[ids[i],ids[j]]=[ids[j],ids[i]];}return ids;}
export function localGrade(q:StudyQuestionData,selected:string[],self?:boolean):StudyAnswer{
 const correctness=self!==undefined?self?'correct':'incorrect':!q.answer.length?'ungraded':q.answer.length===selected.length&&q.answer.every(a=>selected.includes(a))?'correct':'incorrect';
 return {selected,correctness};
}
