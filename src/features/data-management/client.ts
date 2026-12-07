import {localizedFetch as fetch} from '@/i18n/browser';
import type {DataInput,DataOperation} from './model';
export type DataOverview={learnerId:string;items:DataOperation[];erasedCourseIds:string[]};
export async function dataRequest<T>(path='',body?:unknown,key?:string):Promise<T>{
 const response=await fetch('/api/v1/data-operations'+path,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(30000),...(body!==undefined?{method:'POST',headers:{'content-type':'application/json',...(key?{'idempotency-key':key}:{})},body:JSON.stringify(body)}:{})});
 const result=await response.json();if(!response.ok)throw Object.assign(Error(result.error?.message??'操作未完成，请重试。'),{status:response.status});return result.data;
}
export function submitDataOperation(input:DataInput,key:string){return dataRequest<{id:string}>('',input,key);}
