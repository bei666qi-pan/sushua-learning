import {localizedFetch as fetch} from '@/i18n/browser';
import type {AnswerQualitySummary} from './answer-quality-review';

export type AnswerQualityView={
 jobId:string;
 resourceId:string;
 state:string;
 questionCount:number;
 questionVersionIds:string[];
 agreed?:number;
 disagreed?:number;
 manualReviewRequired?:number;
 disagreedVersionIds?:string[];
};

export async function readAnswerQuality(workspaceId:string,documentVersionId:string,signal?:AbortSignal):Promise<AnswerQualityView|null>{
 const response=await fetch(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/answer-review?document=${encodeURIComponent(documentVersionId)}`,{credentials:'same-origin',cache:'no-store',signal});
 const value=await response.json();
 if(!response.ok)throw Object.assign(new Error(value.error?.message??'暂时无法读取复核状态'),{status:response.status,code:value.error?.code});
 if(value.data===null)return null;
 return parseView(value.data);
}

export async function requestAnswerQuality(workspaceId:string,documentVersionId:string,signal?:AbortSignal,questionVersionIds?:string[]):Promise<AnswerQualityView>{
 const response=await fetch(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/answer-review`,{method:'POST',credentials:'same-origin',cache:'no-store',signal,headers:{'content-type':'application/json'},body:JSON.stringify({documentVersionId,...(questionVersionIds?{questionVersionIds}:{})})});
 const value=await response.json();
 if(!response.ok)throw Object.assign(new Error(value.error?.message??'暂时无法启动答案复核'),{status:response.status,code:value.error?.code});
 return parseView(value.data);
}

function parseView(data:unknown):AnswerQualityView{
 if(!record(data)||typeof data.job_id!=='string'||typeof data.resource_id!=='string'||typeof data.state!=='string'||typeof data.question_count!=='number'||!Number.isInteger(data.question_count)||!Array.isArray(data.question_version_ids)||!data.question_version_ids.every((id:unknown)=>typeof id==='string'))throw Error('复核状态不完整，请重新连接');
 return {
  jobId:data.job_id,resourceId:data.resource_id,state:data.state,questionCount:data.question_count,questionVersionIds:data.question_version_ids,
  ...(Number.isInteger(data.agreed)?{agreed:data.agreed as number}:{}),
  ...(Number.isInteger(data.disagreed)?{disagreed:data.disagreed as number}:{}),
  ...(Number.isInteger(data.manual_review_required)?{manualReviewRequired:data.manual_review_required as number}:{}),
  ...(Array.isArray(data.disagreed_version_ids)&&data.disagreed_version_ids.every((id:unknown)=>typeof id==='string')?{disagreedVersionIds:data.disagreed_version_ids as string[]}:{}),
 };
}
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value);}
export function answerQualityMessage(view:Pick<AnswerQualityView,'agreed'|'disagreed'|'manualReviewRequired'>):string{
 const agreed=view.agreed??0,disagreed=view.disagreed??0,manual=view.manualReviewRequired??0;
 if(disagreed>0)return `${agreed} 题一致，${disagreed} 题可能有误`;
 if(manual>0)return `${agreed} 题一致，${manual} 题需人工核对`;
 return `${agreed} 题答案一致`;
}
export type {AnswerQualitySummary};
