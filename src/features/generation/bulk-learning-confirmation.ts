import {confirmQuestion} from '../questions/question-confirmation-client';
import {readCardReview,activateGeneratedCard} from '../flashcards/card-review-client';
export type GeneratedLearningKind='questions'|'flashcards';
type Input={kind:GeneratedLearningKind;workspaceId:string;learnerId:string;jobId:string;versionIds:string[];signal?:AbortSignal;onProgress?:(completed:number)=>void};
/** The user's batch acceptance uses the existing confirmation contract; it does not attest to a manual source review. */
export async function confirmGeneratedLearning(input:Input,fetcher:typeof fetch=fetch):Promise<string>{
 if(![input.workspaceId,input.learnerId,input.jobId].every(uuid)||!input.versionIds.length||input.versionIds.length>50||!input.versionIds.every(uuid))throw new Error('确认请求无效，请刷新页面。');
 const ids=[...new Set(input.versionIds)];
 const request:typeof fetch=(url,init)=>fetcher(url,{...init,signal:input.signal?AbortSignal.any([input.signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000)});
 let completed=0;
 for(const versionId of ids){
  input.signal?.throwIfAborted();
  if(input.kind==='questions'){
   const response=await request(`/api/v1/question-versions/${versionId}/review`,{credentials:'same-origin',cache:'no-store'});
   if(!response.ok)throw new Error('暂时无法读取题目，请重试。');
   const body=await response.json(),data=body?.data;
   if(body?.meta?.schema_version!=='sushua.api.v1'||body.meta.learner_id!==input.learnerId||!data||!uuid(data.id)||data.versionId!==versionId||data.workspaceId!==input.workspaceId||!['draft','ready'].includes(data.status))throw new Error('题目或学习身份已变化，请刷新后重试。');
   if(data.status!=='ready')await confirmQuestion({questionId:data.id,questionVersionId:versionId,idempotencyKey:`batch:${input.jobId}:${versionId}`,reviewed:true,signal:input.signal},request);
  }else{
   const card=await readCardReview({workspaceId:input.workspaceId,versionId,signal:input.signal},request);
   if(card.learnerId!==input.learnerId)throw new Error('学习身份已变化，请刷新后重试。');
   if(card.status!=='ready'){
    if(!card.canConfirm||card.status!=='draft')throw new Error('有闪卡暂时无法确认，请逐张查看。');
    await activateGeneratedCard(card,request);
   }
  }
  input.signal?.throwIfAborted();input.onProgress?.(++completed);
 }
 return `/${input.kind==='questions'?'practice':'reviews'}/${input.workspaceId}${input.kind==='flashcards'?'?queue=new':''}`;
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
