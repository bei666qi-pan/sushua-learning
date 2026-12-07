import {isFeatureEnabled} from '@/lib/feature-flags';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getGuestSessionServer} from '@/features/auth/guest-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {getAuthServer} from '@/features/auth/server';
import {getLearnerResolutionServer} from '@/features/legacy/server';
import {authorizeAnnotation} from './server';
import {scopeKey,validScope,type AnnotationScope} from './model';
export type AnnotationClaimResult={status:string;learner_id:string;from_learner_id:string;workspace_id:string|null;scopes?:string[]};
export async function claimAnnotations(request:Request,input:{workspaceId?:string;scope?:AnnotationScope}){
 const session=await getAuthServer().api.getSession({headers:request.headers});if(!session?.user)throw Error('authentication_required');
 const cookie=(request.headers.get('cookie')??'').split(';').map(s=>s.trim()).find(s=>s.startsWith('sushua.guest='))?.slice('sushua.guest='.length);
 const proof=cookie?await getGuestSessionServer().getClaimProof(cookie):undefined;if(!proof)throw Error('invalid_guest_proof');
 const learnerId=await getLearnerResolutionServer().forUser(session.user.id);
 if(input.scope)await authorizeAnnotation(request,{learnerId,kind:'user',userId:session.user.id},input.scope);
 return getPostgresServerRuntime().withTenant({learnerId,userId:session.user.id},async tx=>{
  const row=await tx.query<{result:AnnotationClaimResult}>('SELECT claim_annotation_scope_v1($1,$2,$3,$4) AS result',[proof.learnerId,proof.tokenHash,input.workspaceId??null,input.scope?scopeKey(input.scope):null]);return row.rows[0].result;
 });
}
export function annotationClaimError(error:unknown){
 const code=error instanceof Error?error.message:'';
 const messages:Record<string,string>={authentication_required:'请先登录后认领。',invalid_guest_proof:'游客证明已过期，暂时无法认领。',claim_work_running:'资料仍在处理，请完成后重试认领。',claim_not_found:'未找到可以认领的资料。',claim_already_owned:'这份标记已经由其他账号认领。',annotation_not_found:'暂时无法访问这道题。'};
 return Response.json({error:{code:messages[code]?code:'annotation_claim_failed',message:messages[code]??'认领未完成，原资料和标记已保留，请重试。',retryable:code==='claim_work_running'}},{status:code==='authentication_required'?401:code==='invalid_guest_proof'?403:409,headers:{'cache-control':'no-store'}});
}
export async function annotationClaimRoute(request:Request){
 if(!isFeatureEnabled('question_annotations')||!isFeatureEnabled('guest_claim'))return Response.json({error:{code:'not_found'}},{status:404});
 if(request.method==='POST'&&request.headers.get('origin')!==new URL(process.env.APP_URL??request.url).origin)return Response.json({error:{code:'invalid_origin'}},{status:403});
 try{
  if(request.method==='GET'){
   const actor=await getCurrentIdentityServer().resolve(request);if(actor.kind!=='user')return Response.json({data:{canClaim:false}});
   const raw=(request.headers.get('cookie')??'').split(';').map(v=>v.trim()).find(v=>v.startsWith('sushua.guest='))?.slice(13);
   const proof=raw?await getGuestSessionServer().getClaimProof(raw):undefined;
   return Response.json({data:{canClaim:!!proof&&proof.learnerId!==actor.learnerId}},{headers:{'cache-control':'no-store'}});
  }
  const raw=await request.text();if(raw.length>2000)throw Error('invalid_claim_scope');const body=JSON.parse(raw);
  if(!validScope(body.scope)||body.scope.kind!=='bank')throw Error('invalid_claim_scope');
  return Response.json({data:await claimAnnotations(request,{scope:body.scope})},{headers:{'cache-control':'no-store'}});
 }catch(e){return annotationClaimError(e);}
}
