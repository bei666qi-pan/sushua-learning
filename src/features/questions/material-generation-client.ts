import {localizedFetch as fetch} from '@/i18n/browser';
import {isGenerationDifficulty,type GenerationDifficulty} from '../generation/difficulty';
export async function requestMaterialQuestions(input:{workspaceId:string;documentVersionId:string;count:number;difficulty?:GenerationDifficulty;key:string;learnerId?:string;signal?:AbortSignal;fetcher?:typeof fetch}){
 if(input.difficulty!==undefined&&!isGenerationDifficulty(input.difficulty))throw new Error('请选择有效的内容难度');
 if(!Number.isInteger(input.count)||input.count<1||input.count>50)throw new Error('请选择 1–50 道题');
 const response=await (input.fetcher??fetch)(`/api/v1/workspaces/${encodeURIComponent(input.workspaceId)}/questions`,{method:'POST',credentials:'same-origin',signal:input.signal,headers:{'content-type':'application/json','idempotency-key':input.key,...(input.learnerId?{'x-sushua-learner-id':input.learnerId}:{})},body:JSON.stringify({document_version_id:input.documentVersionId,requested_count:input.count,...(input.difficulty===undefined?{}:{difficulty:input.difficulty}),max_source_characters:20000,budget:{}})});
 if(!response.ok)throw new Error('生成任务暂不可用，请重试');
 const body=await response.json();if(typeof body.data?.job_id!=='string')throw new Error('未能确认生成任务');
 return body.data.job_id as string;
}
