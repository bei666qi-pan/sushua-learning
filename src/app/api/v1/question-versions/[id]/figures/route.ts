import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getQuestionReadServer} from '@/features/questions/question-read-server';
import {readOriginalFigures} from '@/features/questions/original-figures';
import {getStorageServer} from '@/features/storage/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
export const runtime='nodejs';
export const dynamic='force-dynamic';
 async function getInLanguage(request:Request,context:{params:Promise<{id:string}>}){
 if(!isFeatureEnabled('grounded_generation'))return new Response(null,{status:404});
 const identity=await getCurrentIdentityServer().resolve(request);
 const expected=request.headers.get('x-expected-learner-id');
 if(expected&&expected!==identity.learnerId)return Response.json({error:{message:'学习身份已变化，请切回原账号。'}},{status:409,headers:{'cache-control':'no-store'}});
 let response:Response;
 try{
  const items=await readOriginalFigures(identity,(await context.params).id,getQuestionReadServer(),getStorageServer());
  response=Response.json({data:{items},meta:{learnerId:identity.learnerId}},{headers:{'cache-control':'private, no-store'}});
 }catch{response=Response.json({error:{message:'题目图表暂时无法读取，请重试。'}},{status:404,headers:{'cache-control':'no-store'}});}
 if(identity.kind==='guest')response.headers.append('set-cookie',identity.setCookie);
 return response;
}

export const GET = withRequestLanguage(getInLanguage);
