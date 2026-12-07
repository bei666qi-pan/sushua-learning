import {readCourseBody} from '../courses/request-body';
type Identity={userId:string;sessionId:string};
type Dependencies={enabled:boolean;identity(request:Request):Promise<Identity|null>;allow(userId:string):Promise<boolean>;
 challenge(identity:Identity):Promise<string>;consume(identity:Identity,nonce:string):Promise<boolean>;
 verify(token:string,nonce:string):Promise<string|undefined>;linked(userId:string,subject:string):Promise<boolean>;
 exchange(code:string,subject:string):Promise<{status:'verified';refreshToken:string}|{status:'rejected'|'unknown'}>;
 store(identity:Identity,subject:string,refreshToken:string):Promise<boolean>;issue(identity:Identity):Promise<string>};
export function createAccountDeletionAppleHandler(input:Dependencies){
 const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});
 return async(request:Request,challengeOnly=false)=>{
  if(!input.enabled)return json({error:{code:'not_found'}},404);
  if(request.method!=='POST')return json({error:{code:'method_not_allowed'}},405);
  if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('sec-fetch-site')==='cross-site')return json({error:{code:'invalid_origin'}},403);
  try{
   const identity=await input.identity(request);
   if(!identity)return json({error:{code:'authentication_required',message:'请先登录。'}},401);
   if(!await input.allow(identity.userId))return json({error:{code:'rate_limited',message:'验证次数过多，请稍后重试。'}},429);
   if(challengeOnly)return json({data:{nonce:await input.challenge(identity)}});
   if(!request.headers.get('content-type')?.startsWith('application/json'))return json({error:{code:'invalid_request'}},400);
   let body:unknown;try{body=JSON.parse((await readCourseBody(request,24000)).toString('utf8'));}catch{return json({error:{code:'invalid_request'}},400);}
   if(!body||typeof body!=='object'||!('token' in body)||typeof body.token!=='string'||body.token.length>16000||!('code' in body)||typeof body.code!=='string'||!body.code||body.code.length>4096||!('nonce' in body)||typeof body.nonce!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(body.nonce))return json({error:{code:'invalid_request'}},400);
   const subject=await input.verify(body.token,body.nonce);
   if(!subject||!await input.linked(identity.userId,subject)||!await input.consume(identity,body.nonce))return json({error:{code:'verification_failed',message:'苹果账号验证未完成，请重试。'}},401);
   const exchange=await input.exchange(body.code,subject);
   if(exchange.status!=='verified')return json({error:{code:'verification_unavailable',message:'苹果授权未确认，请重新验证。'}},503);
   const latest=await input.identity(request);
   if(!latest||latest.userId!==identity.userId||latest.sessionId!==identity.sessionId||!await input.store(identity,subject,exchange.refreshToken))return json({error:{code:'identity_changed',message:'登录状态已变化，请重新验证。'}},401);
   return json({data:{proof:await input.issue(identity),expiresInSeconds:300}});
  }catch(error){
   if(error instanceof Error&&error.message==='account_banned')return json({error:{code:'account_banned',message:'此账号已被停用，请联系管理员。'}},403);
   return json({error:{code:'verification_unavailable',message:'暂时无法验证苹果账号，请稍后重试。'}},503);
  }
 };
}
