import {v7 as uuidv7} from 'uuid';
import type {CurrentIdentity} from '@/features/auth/current-identity';
import type {createQuestionReviewModule} from './question-review-module';

export function createQuestionReviewHandler(input:{enabled:boolean;identity?:{resolve(request:Request):Promise<CurrentIdentity>};reviews?:ReturnType<typeof createQuestionReviewModule>}) {
  return async(request:Request,versionId:string)=>{
    const headers=new Headers({'cache-control':'private, no-store'});
    const failure=(status:number)=>Response.json({error:{code:status===404?'question_review_not_found':'question_review_unavailable',
      message:status===404?'题目不可核对或没有编辑权限':'暂时无法读取核对内容',retryable:status===503},request_id:uuidv7()},{status,headers});
    if(!input.enabled) return failure(404);
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(versionId)) return failure(404);
    if(!input.identity||!input.reviews) return failure(503);
    try {
      const identity=await input.identity.resolve(request);
      const expected=request.headers.get('x-expected-learner-id');
      if(expected&&expected!==identity.learnerId) return Response.json({error:{code:'learner_changed',message:'学习身份已变化，请切回原账号。',retryable:false},request_id:uuidv7()},{status:409,headers});
      if(identity.kind==='guest') headers.set('set-cookie',identity.setCookie);
      const question=await input.reviews.read({learnerId:identity.learnerId},versionId);
      if(question.versionId!==versionId) return failure(503);
      return Response.json({data:question,meta:{schema_version:'sushua.api.v1',request_id:uuidv7(),learner_id:identity.learnerId}},{headers});
    }catch(error){return failure(error instanceof Error&&error.message==='question_review_not_found'?404:503);}
  };
}
