import type {PostgresRuntime} from '@/db/postgres/runtime';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {routedChatCompletion} from '../ai/chat-transport';
import {webCitations} from '../ai/response-wire';
import {readAiControl} from '../ai/ai-control';
import {searchDeepSeekPages} from '../courses/deepseek-web-fetch';
import {createCorrectionJournal,type CorrectionActor,type CorrectionScope} from './transcript-correction-store';
import {correctTranscript,prepareTranscriptTerms,type CorrectionInput,type CorrectionPorts,type CorrectionReceipt} from './transcript-correction-run';
import type {TranscriptEvidence} from './transcript-correction';

export function transcriptCorrectionEnabled(learnerId?:string,env:Readonly<Record<string,string|undefined>>=process.env){
 if(!isFeatureEnabled('audio_transcript_correction',env))return false;
 const canary=env.TRANSCRIPT_CORRECTION_LEARNERS?.split(',').map(s=>s.trim()).filter(Boolean);
 return !canary?.length||!!learnerId&&canary.includes(learnerId);
}

export async function readTermWebEvidence(receipt:CorrectionReceipt,_signal:AbortSignal):Promise<TranscriptEvidence[]>{return receipt.evidence??[];}

export async function answerTranscriptTerms(system:string,input:unknown,signal:AbortSignal,schema?:Record<string,unknown>,web=false,options:{env?:Readonly<Record<string,string|undefined>>;fetcher?:typeof fetch}={}):Promise<CorrectionReceipt>{
 if(web){
  const query=(input as {searchQuery:string}).searchQuery;
  const result=await searchDeepSeekPages(query,signal,options);
  const evidence=result.results.map((r,i)=>({id:'web:'+i,url:r.url,text:r.title+'\n'+r.text.slice(0,4000)}));
  return {provider:'deepseek',model:'web-search',reply:JSON.stringify(result.results),usage:result.usage,evidence,webSources:result.results.map(r=>({url:r.url,title:r.title}))};
 }
 const env=options.env??process.env,control=readAiControl('course.notes',4096,20000);
 const {response,provider,model}=await routedChatCompletion({preserveSourceLanguage:true,env,fetcher:options.fetcher,signal,timeoutMs:control.timeoutMs,webSearch:false,executionOptions:{thinking:'disabled',effort:'low'},
  body:{messages:[{role:'system',content:system},{role:'user',content:JSON.stringify(input)}],max_completion_tokens:control.maxOutputTokens,temperature:0.2,
   ...(schema?{tools:[{type:'function',function:{name:'submit_term_corrections',description:'仅提交术语替换建议，不执行外部操作',parameters:schema}}],tool_choice:{type:'function',function:{name:'submit_term_corrections'}}}:{})}});
 const body=await response.json(),message=body.choices?.[0]?.message;
 const reply=message?.tool_calls?.find((c:{function?:{name?:string}})=>c.function?.name==='submit_term_corrections')?.function?.arguments??message?.content;
 // Persist even malformed/unfinished replies; interpretation happens after the journal save.
 return {reply:typeof reply==='string'?reply:JSON.stringify(body),provider,model,usage:body.usage,...(typeof body.id==='string'?{requestId:body.id}:{}),webSources:webCitations(message)};
}

export function transcriptCorrectionService(runtime:PostgresRuntime,actor:CorrectionActor,scope:CorrectionScope,options:{env?:Readonly<Record<string,string|undefined>>;fetcher?:typeof fetch}={}){
 const journal=createCorrectionJournal(runtime,actor,scope);
 const ports:CorrectionPorts={journal,readWebEvidence:readTermWebEvidence,
  answer:(system,input,signal,schema,web)=>answerTranscriptTerms(system,input,signal,schema,web,options),
  async saveResult(_key,result){console.info(JSON.stringify({event:'transcript.correction',scope:scope.kind,sourceId:scope.id,status:result.status,patches:result.patches.length,unresolved:result.unresolved.length,durationMs:result.elapsedMs}));},
 };
 return {journal,ports,prepare:(input:CorrectionInput,signal?:AbortSignal)=>prepareTranscriptTerms(input,ports,signal),correct:(input:CorrectionInput,signal?:AbortSignal)=>correctTranscript(input,ports,signal)};
}
