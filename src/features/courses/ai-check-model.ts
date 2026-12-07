import {createHash} from 'node:crypto';
import type {NoteNode} from './model';
import {validateQuestionEdit,type QuestionEdit} from '@/features/questions/question-management';

export type CheckEntry={id:string;label:string;text:string};
export type CheckSource={id:string;text:string};
export type CheckFinding={targetId:string;reason:string;evidence:{sourceId:string;quote:string};replacement:string|null};
export type CheckPart={entryIds:string[];findings:CheckFinding[];receipt:unknown};
export type CheckCheckpoint={fingerprint:string;parts:CheckPart[];pending?:number;response?:{reply:string;receipt:unknown};rejectedReceipts?:unknown[]};
export function noteCheckEntries(content:NoteNode){
 const entries:CheckEntry[]=[];
 const visit=(node:NoteNode,path:string)=>{
  if(node.type==='text'&&node.text?.trim())entries.push({id:path+'.text',label:`正文 ${entries.length+1}`,text:node.text});
  if((node.type==='inlineMath'||node.type==='blockMath')&&typeof node.attrs?.latex==='string')entries.push({id:path+'.attrs.latex',label:`公式 ${entries.length+1}`,text:node.attrs.latex});
  node.content?.forEach((child,index)=>visit(child,`${path}.content.${index}`));
 };
 visit(content,'content');return entries;
}
export function questionCheckEntries(question:QuestionEdit){
 return [{id:'stem',label:'题干',text:question.stem},...question.options.map((o,i)=>({id:`options.${i}.text`,label:`选项 ${o.id}`,text:o.text})),...question.answer.map((text,i)=>({id:`answer.${i}`,label:`答案 ${i+1}`,text})),{id:'explanation',label:'解析',text:question.explanation}].filter(e=>e.text.trim());
}
/** Findings must resolve to the frozen user target and quote supplied evidence exactly. */
export function parseCheckFindings(reply:string,entries:CheckEntry[],sources:CheckSource[]):CheckFinding[]{
 const parsed=JSON.parse(reply) as {findings?:unknown};
 if(!parsed||!Array.isArray(parsed.findings)||parsed.findings.length>50)throw Error('ai_check_invalid');
 const targets=new Map(entries.map(e=>[e.id,e.text])),evidence=new Map([...sources.map(s=>[s.id,s.text] as const),...entries.map(e=>['target:'+e.id,e.text] as const)]),seen=new Set<string>();
 return parsed.findings.map((raw:unknown)=>{
  const item=raw as CheckFinding;
  if(!item||typeof item.targetId!=='string'||!targets.has(item.targetId)||seen.has(item.targetId)||typeof item.reason!=='string'||!item.reason.trim()||item.reason.length>2000||!item.evidence||typeof item.evidence.sourceId!=='string'||typeof item.evidence.quote!=='string'||!item.evidence.quote.trim()||item.evidence.quote.length>4000||!evidence.get(item.evidence.sourceId)?.includes(item.evidence.quote)||item.replacement!==null&&(typeof item.replacement!=='string'||!item.replacement.trim()||item.replacement.length>20000))throw Error('ai_check_invalid');
  seen.add(item.targetId);return {targetId:item.targetId,reason:item.reason,evidence:{sourceId:item.evidence.sourceId,quote:item.evidence.quote},replacement:item.replacement};
 });
}
/** Only explicit adoption calls this function; unrelated nodes and answer history are untouched. */
export function applyCheckPatches<T>(base:T,entries:CheckEntry[],findings:CheckFinding[],selected:string[]):T{
 const value=structuredClone(base),byId=new Map(findings.map(f=>[f.targetId,f]));
 if(!selected.length||new Set(selected).size!==selected.length)throw Error('ai_check_invalid');
 for(const id of selected){
  const entry=entries.find(e=>e.id===id),finding=byId.get(id);
  if(!entry||!finding||finding.replacement===null)throw Error('ai_check_invalid');
  const path=id.split('.');let parent=value as Record<string,unknown>;
  for(const part of path.slice(0,-1)){if(['__proto__','constructor','prototype'].includes(part)||!parent||typeof parent!=='object')throw Error('ai_check_invalid');parent=parent[part] as Record<string,unknown>;}
  const key=path.at(-1)!;if(['__proto__','constructor','prototype'].includes(key))throw Error('ai_check_invalid');
  if(!parent||typeof parent!=='object'||parent[key]!==entry.text)throw Error('version_conflict');
  parent[key]=finding.replacement;
 }
 return value;
}
export function applyQuestionCheck(base:QuestionEdit,type:string,entries:CheckEntry[],findings:CheckFinding[],selected:string[]){return validateQuestionEdit(type,applyCheckPatches(base,entries,findings,selected));}

export async function runAICheck(entries:CheckEntry[],sources:CheckSource[],previous:CheckCheckpoint|undefined,deps:{save:(value:CheckCheckpoint)=>Promise<void>;answer:(input:{entries:CheckEntry[];sources:CheckSource[]})=>Promise<{reply:string;receipt:unknown}>;beforePart?:(entries:CheckEntry[])=>Promise<void>}){
 const fingerprint=createHash('sha256').update(JSON.stringify({entries,sources})).digest('hex');
 const checkpoint:CheckCheckpoint=structuredClone(previous??{fingerprint,parts:[]});
 if(checkpoint.fingerprint!==fingerprint)throw Error('version_conflict');
 if(checkpoint.pending!==undefined)throw Error('ai_check_uncertain');
 const batches=checkBatches(entries);
 if(!Array.isArray(checkpoint.parts)||checkpoint.parts.length>batches.length)throw Error('ai_check_invalid');
 checkpoint.parts.forEach((part,i)=>{if(JSON.stringify(part.entryIds)!==JSON.stringify(batches[i].map(e=>e.id)))throw Error('ai_check_invalid');parseCheckFindings(JSON.stringify({findings:part.findings}),batches[i],sources);});
 for(let index=checkpoint.parts.length;index<batches.length;index++){
  const entries=batches[index];
  if(!checkpoint.response){
   await deps.beforePart?.(entries);checkpoint.pending=index;await deps.save(checkpoint);
   const result=await deps.answer({entries,sources});checkpoint.response=result;delete checkpoint.pending;await deps.save(checkpoint);
  }
  let findings:CheckFinding[];
  try{findings=parseCheckFindings(checkpoint.response.reply,entries,sources);}catch(error){(checkpoint.rejectedReceipts??=[]).push(checkpoint.response.receipt);delete checkpoint.response;await deps.save(checkpoint);throw error;}
  checkpoint.parts.push({entryIds:entries.map(e=>e.id),findings,receipt:checkpoint.response.receipt});delete checkpoint.response;await deps.save(checkpoint);
 }
 return checkpoint;
}

export function checkBatches(entries:CheckEntry[]){
 const batches:CheckEntry[][]=[];let batch:CheckEntry[]=[],size=0;
 for(const entry of entries){if(entry.text.length>20000)throw Error('ai_check_target_too_large');if(size+entry.text.length>20000&&batch.length){batches.push(batch);batch=[];size=0;}batch.push(entry);size+=entry.text.length;}
 if(batch.length)batches.push(batch);
 return batches;
}
