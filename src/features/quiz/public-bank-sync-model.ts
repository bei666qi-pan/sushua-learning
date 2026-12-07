import type {Question} from '@/lib/types';
import {validId} from '@/features/continuity/model';
import type {BankProgress} from './bank-progress';

export type BankDraft={selected:string[];text:string};
export type SharedBankProgress=BankProgress&{currentQuestionId?:string;drafts?:Record<string,BankDraft>};
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const keys=(value:Record<string,unknown>,allowed:string[])=>Object.keys(value).every(k=>allowed.includes(k));
const numericId=(id:unknown):id is string=>typeof id==='string'&&/^[1-9]\d{0,15}$/.test(id)&&Number.isSafeInteger(Number(id));

/** Reject unknown or stale fields instead of silently discarding learner data. */
export function parseSharedBankProgress(value:unknown,questions:Question[]):SharedBankProgress{
 if(!record(value)||!keys(value,['version','roundId','position','answers','completed','currentQuestionId','drafts'])||value.version!==2||!validId(value.roundId)||typeof value.completed!=='boolean'||!record(value.position)||!record(value.answers))throw Error('invalid_request');
 const ids=new Set(questions.map(q=>String(q.id)));
 if(ids.size!==questions.length||questions.length>10000||questions.some(q=>!Number.isSafeInteger(q.id)||q.id<=0))throw Error('source_changed');
 const validQuestion=(id:unknown):id is string=>numericId(id)&&ids.has(id);
 const p=value.position;
 if(!keys(p,['index','chapter','shuffle','order','wrongOnly','wrongRound','tab'])||!Number.isSafeInteger(p.index)||Number(p.index)<0||Number(p.index)>100000||typeof p.chapter!=='string'||p.chapter.length>500||typeof p.shuffle!=='boolean'||typeof p.wrongOnly!=='boolean'||!['quiz','memo','wrong','search'].includes(String(p.tab)))throw Error('invalid_request');
 const list=(input:unknown):string[]=>{
  if(!Array.isArray(input)||input.length>10000||!input.every(validQuestion)||new Set(input).size!==input.length)throw Error('invalid_request');
  return input;
 };
 const order=list(p.order),wrongRound=list(p.wrongRound);
 const answers:SharedBankProgress['answers']={};
 for(const [id,input] of Object.entries(value.answers)){
  if(!validQuestion(id)||!record(input)||!keys(input,['selected','correctness','revealed','hintsUsed'])||!Array.isArray(input.selected)||input.selected.length>26||!input.selected.every(x=>typeof x==='string'&&x.length<=100000)||!['correct','incorrect','partial','ungraded'].includes(String(input.correctness))||input.revealed!==undefined&&typeof input.revealed!=='boolean'||input.hintsUsed!==undefined&&(!Number.isSafeInteger(input.hintsUsed)||Number(input.hintsUsed)<0||Number(input.hintsUsed)>10000))throw Error('invalid_request');
  answers[id]={selected:input.selected,correctness:String(input.correctness),...(input.revealed===undefined?{}:{revealed:input.revealed as boolean}),...(input.hintsUsed===undefined?{}:{hintsUsed:Number(input.hintsUsed)})};
 }
 let drafts:Record<string,BankDraft>|undefined;
 if(value.drafts!==undefined){
  if(!record(value.drafts))throw Error('invalid_request');drafts={};
  for(const [id,input] of Object.entries(value.drafts)){
   if(!validQuestion(id)||!record(input)||!keys(input,['selected','text'])||!Array.isArray(input.selected)||input.selected.length>26||!input.selected.every(x=>typeof x==='string'&&x.length<=100000)||typeof input.text!=='string'||input.text.length>100000)throw Error('invalid_request');
   drafts[id]={selected:input.selected,text:input.text};
  }
 }
 if(value.currentQuestionId!==undefined&&!validQuestion(value.currentQuestionId))throw Error('invalid_request');
 return {version:2,roundId:value.roundId,position:{index:Number(p.index),chapter:p.chapter,shuffle:p.shuffle,order,wrongOnly:p.wrongOnly,wrongRound,tab:p.tab as BankProgress['position']['tab']},answers,completed:value.completed,...(value.currentQuestionId===undefined?{}:{currentQuestionId:value.currentQuestionId}),...(drafts===undefined?{}:{drafts})};
}
