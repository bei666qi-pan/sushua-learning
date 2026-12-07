import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createReviewSummary} from '@/features/courses/review-summary';
import {parseReviewScope,reviewScopeKeys} from '@/features/courses/review-scope';
import {readContentReview} from '@/features/courses/content-review-store';
export const runtime='nodejs';
export const dynamic='force-dynamic';
 async function getInLanguage(request:Request){
 if(!isFeatureEnabled('course_space_v2'))return Response.json({error:{message:'页面不可用'}},{status:404});
 if(request.headers.get('sec-fetch-site')==='cross-site')return Response.json({error:{message:'请求来源不被允许'}},{status:403});
 try{
  const params=new URL(request.url).searchParams;
  if([...params.keys()].some(key=>!(reviewScopeKeys as readonly string[]).includes(key)))throw Error('invalid_review_scope');
  const scope=parseReviewScope(params);
  const identity=await getCurrentIdentityServer().resolve(request);
  const expected=request.headers.get('x-sushua-learner-id');
  if(expected&&expected!==identity.learnerId)return Response.json({error:{message:'学习身份已变化，请重新打开。'}},{status:409});
  const options={flashcards:isFeatureEnabled('flashcards_v1')&&isFeatureEnabled('fsrs_v1'),wrong:isFeatureEnabled('wrong_questions_v2')};
  const data=scope?await readContentReview(getPostgresServerRuntime(),identity.learnerId,scope,options):await createReviewSummary(getPostgresServerRuntime()).read(identity.learnerId,options);
  const response=Response.json({data:scope?{...data,practiceEnabled:isFeatureEnabled('server_attempts')&&isFeatureEnabled('grounded_generation'),variantsEnabled:isFeatureEnabled('variants_v1')&&isFeatureEnabled('async_ingestion')&&isFeatureEnabled('grounded_generation')}:data},{headers:{'cache-control':'private, no-store',vary:'Cookie'}});
  if(identity.kind==='guest')response.headers.set('set-cookie',identity.setCookie);
  return response;
 }catch(error){const code=error instanceof Error?error.message:'';return Response.json({error:{message:code==='review_scope_not_found'?'这份学习内容不存在或已移出课程。':'复习内容暂时无法读取，请重试。'}},{status:code==='invalid_review_scope'?400:code==='review_scope_not_found'?404:503,headers:{'cache-control':'private, no-store'}});}
}

export const GET = withRequestLanguage(getInLanguage);
