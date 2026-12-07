import {currentGenerationLocale} from '@/i18n/generation';
import type {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {v7 as uuidv7} from 'uuid';
import {publicTutorOutput,type TutorMode,type TutorOutput} from './contracts';
export type BankTutorScope={learnerId:string;bankSlug:string;questionId:number;roundId:string;contextHash:string};
export type BankTutorAction={mode:TutorMode;parentId?:string;stepId?:string;causeCode?:string;response?:string[]};
type Row={id:string;idempotency_key:string;mode:TutorMode;state:string;output:string|null;request:string;selected_answer:string|null;request_hash:string;updated_at:number;error:string|null};
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function createBankTutorStore(db:DatabaseSync){
 db.exec(`CREATE TABLE IF NOT EXISTS bank_learning_assists(id TEXT PRIMARY KEY,learner_id TEXT NOT NULL,bank_slug TEXT NOT NULL,question_id INTEGER NOT NULL,round_id TEXT NOT NULL,context_hash TEXT NOT NULL,idempotency_key TEXT NOT NULL,request_hash TEXT NOT NULL,mode TEXT NOT NULL,request TEXT NOT NULL,state TEXT NOT NULL,output TEXT,selected_answer TEXT,error TEXT,updated_at INTEGER NOT NULL,UNIQUE(learner_id,bank_slug,question_id,round_id,idempotency_key)); CREATE INDEX IF NOT EXISTS bank_assists_scope ON bank_learning_assists(learner_id,bank_slug,question_id,round_id,context_hash);`);
 const values=(s:BankTutorScope)=>[s.learnerId,s.bankSlug,s.questionId,s.roundId,s.contextHash];
 const where='learner_id=? AND bank_slug=? AND question_id=? AND round_id=? AND context_hash=?';
 function find(s:BankTutorScope,id:string){const row=db.prepare(`SELECT * FROM bank_learning_assists WHERE ${where} AND id=?`).get(...values(s),id) as Row|undefined;if(!row)throw Error('tutor_not_found');return row;}
 function present(row:Row){const full=row.output?JSON.parse(row.output) as TutorOutput:null;return {requestKey:row.idempotency_key,id:row.id,mode:row.mode,state:row.state,error:row.error,retryRequest:JSON.parse(row.request) as BankTutorAction,output:full?publicTutorOutput(full,!!row.selected_answer) as Record<string,unknown>:null,selectedAnswer:row.selected_answer,correct:full?.kind==='drill'&&row.selected_answer?full.answer.includes(row.selected_answer):null,sources:[]};}
 return {
  start(s:BankTutorScope,key:string,action:BankTutorAction){
   const requestHash=hash({...action,...(currentGenerationLocale() !== "zh-CN" ? {outputLocale:currentGenerationLocale()} : {})});
   const existing=db.prepare('SELECT * FROM bank_learning_assists WHERE learner_id=? AND bank_slug=? AND question_id=? AND round_id=? AND idempotency_key=?').get(s.learnerId,s.bankSlug,s.questionId,s.roundId,key) as (Row&{context_hash:string})|undefined;
   if(existing){if(existing.request_hash!==requestHash||existing.context_hash!==s.contextHash)throw Error('tutor_request_conflict');return {created:false,item:present(existing)};}
   const id=uuidv7();db.prepare('INSERT INTO bank_learning_assists(id,learner_id,bank_slug,question_id,round_id,context_hash,idempotency_key,request_hash,mode,request,state,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id,...values(s),key,requestHash,action.mode,JSON.stringify(action),'running',Date.now());
   return {created:true,item:present(find(s,id))};
  },
  list(s:BankTutorScope){db.prepare(`UPDATE bank_learning_assists SET state='failed',error='tutor_interrupted' WHERE ${where} AND state='running' AND updated_at<?`).run(...values(s),Date.now()-240000);return (db.prepare(`SELECT * FROM bank_learning_assists WHERE ${where} ORDER BY id DESC LIMIT 60`).all(...values(s)) as Row[]).map(present);},
  finish(s:BankTutorScope,id:string,output:TutorOutput){const row=find(s,id);if(row.state!=='running')throw Error('tutor_context_changed');db.prepare(`UPDATE bank_learning_assists SET output=?,state='succeeded',updated_at=? WHERE ${where} AND id=? AND state='running'`).run(JSON.stringify(output),Date.now(),...values(s),id);},
  fail(s:BankTutorScope,id:string,code='tutor_generation_failed'){const error=(/^(tutor|teacher|ai)_[a-z_]+$/.test(code)||['budget_exceeded','rate_limited','network','timeout','authentication','unavailable'].includes(code))?code:'tutor_generation_failed';db.prepare(`UPDATE bank_learning_assists SET state='failed',error=?,updated_at=? WHERE ${where} AND id=? AND state='running'`).run(error,Date.now(),...values(s),id);},
  focus(s:BankTutorScope,action:BankTutorAction){
   if(!['clarify','example','drill','check'].includes(action.mode)){if(action.parentId||action.stepId||action.causeCode)throw Error('tutor_focus_invalid');return undefined;}
   if(!action.parentId)throw Error('tutor_focus_invalid');const row=find(s,action.parentId);const output=row.output?JSON.parse(row.output) as TutorOutput:null;
   if(row.state!=='succeeded'||output?.kind!=='lesson'||JSON.stringify((JSON.parse(row.request) as BankTutorAction).response??[])!==JSON.stringify(action.response??[]))throw Error('tutor_focus_invalid');
   const step=output.steps.find(step=>step.id===action.stepId),cause=output.possibleCauses.find(c=>c.code===action.causeCode);
   if(action.stepId&&action.causeCode||action.stepId&&!step||action.causeCode&&!cause||['clarify','example'].includes(action.mode)&&!step||action.mode!=='check'&&!step&&!cause)throw Error('tutor_focus_invalid');
   return step?{step}:cause?{confirmedPossibleCause:cause}:{summary:output.summary};
  },
  answer(s:BankTutorScope,id:string,answer:string){const row=find(s,id);const output=row.output?JSON.parse(row.output) as TutorOutput:null;if(row.state!=='succeeded'||output?.kind!=='drill')throw Error('tutor_not_found');if(!output.options.some(o=>o.id===answer))throw Error('tutor_answer_invalid');if(row.selected_answer&&row.selected_answer!==answer)throw Error('tutor_answer_conflict');db.prepare(`UPDATE bank_learning_assists SET selected_answer=? WHERE ${where} AND id=?`).run(answer,...values(s),id);return {accepted:true};}
 };
}
