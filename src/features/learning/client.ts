import type {Locale} from '@/i18n/locale';
import {localizedFetch as fetch} from '@/i18n/browser';
import type {NoteSettings} from '../courses/progressive-model';
import type {QuestionMode} from './question-mode';
import type {PreparationView} from './preparation';
import type {GenerationIntent} from './generation-intent';
import type {GenerationStrategy} from './generation-strategy';
import {readRetryAfterMs} from '../capacity/retry';
export async function preparationRequest(workspace:string,document?:string,body?:{outputLocale?:Locale;generateQuestions?:boolean;generateNotes?:boolean;noteSettings?:NoteSettings;questionMode?:QuestionMode;useMaterial?:true;continue?:true;requestKey?:string;documentVersionId:string;difficulty?:number;retry?:true;intent?:GenerationIntent;count?:number;strategy?:GenerationStrategy;documentKind?:'questions'|'material'},signal?:AbortSignal):Promise<PreparationView>{
 const requestStartedAt=Date.now();
 const timeout=AbortSignal.timeout(15_000),requestSignal=signal?AbortSignal.any([signal,timeout]):timeout;
 let response:Response;
 try{response=await fetch(`/api/v1/workspaces/${encodeURIComponent(workspace)}/learning${document?`?document=${encodeURIComponent(document)}`:''}`,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',signal:requestSignal,...(body?{headers:{'content-type':'application/json',...(body.outputLocale?{'x-sushua-output-locale':body.outputLocale}:{})},body:JSON.stringify({...body,outputLocale:undefined})}:{})});}
 catch(cause){if(timeout.aborted&&!signal?.aborted)throw new DOMException('读取整理进度超时','TimeoutError');throw cause;}
 const responseReceivedAt=Date.now();
 const value=await response.json();if(!response.ok)throw Object.assign(new Error(value.error?.message??'暂时无法读取整理进度'),{status:response.status,code:value.error?.code,retryAfter:readRetryAfterMs(response.headers.get('retry-after'))/1000});
 if(!value.data||typeof value.data.readyCount!=='number')throw Error('整理进度不完整，请重新连接');if(typeof window!=='undefined'&&!body){const serverTimeMs=Number(response.headers.get('server-timing')?.match(/clock;desc="(\d+)"/)?.[1]);if(Number.isFinite(serverTimeMs)&&serverTimeMs>0){if(performance.getEntriesByName('sushua:preparation-received').length>=256)performance.clearMarks('sushua:preparation-received');performance.mark('sushua:preparation-received',{detail:{preparationId:value.data.id,traceId:value.data.traceId??value.data.documentVersionId,resultRevision:value.data.resultRevision,requestStartedAt,responseReceivedAt,serverTimeMs,readyCount:value.data.readyCount}});}}return value.data;
}
