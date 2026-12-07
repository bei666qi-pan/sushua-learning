import {readCourseBody} from '../courses/request-body';
type Identity={userId:string;sessionId:string};
type Dependencies={enabled:boolean;identity(request:Request):Promise<Identity|null>;allow(userId:string):Promise<boolean>;
 verifyPassword(request:Request,password:string):Promise<boolean>;issue(identity:Identity):Promise<string>};
export function createAccountDeletionReauthHandler(input:Dependencies){
 const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});
 return async(request:Request)=>{
  if(!input.enabled)return json({error:{code:'not_found'}},404);
  if(request.method!=='POST')return json({error:{code:'method_not_allowed'}},405);
  if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('sec-fetch-site')==='cross-site')return json({error:{code:'invalid_origin'}},403);
  try{
   const identity=await input.identity(request);
   if(!identity)return json({error:{code:'authentication_required',message:'请先登录。'}},401);
   if(!request.headers.get('content-type')?.startsWith('application/json'))return json({error:{code:'invalid_request'}},400);
   let password:unknown;
   try{password=JSON.parse((await readCourseBody(request,2048)).toString('utf8'))?.password;}catch{return json({error:{code:'invalid_request'}},400);}
   if(typeof password!=='string'||password.length<1||password.length>128)return json({error:{code:'invalid_request'}},400);
   if(!await input.allow(identity.userId))return json({error:{code:'rate_limited',message:'验证次数过多，请稍后重试。'}},429);
   if(!await input.verifyPassword(request,password))return json({error:{code:'verification_failed',message:'密码不正确，请重试。'}},401);
   const latest=await input.identity(request);
   if(!latest||latest.userId!==identity.userId||latest.sessionId!==identity.sessionId)return json({error:{code:'identity_changed',message:'登录状态已变化，请重新验证。'}},401);
   return json({data:{proof:await input.issue(identity),expiresInSeconds:300}});
  }catch(error){
   if(error instanceof Error&&error.message==='account_banned')return json({error:{code:'account_banned',message:'此账号已被停用，请联系管理员。'}},403);
   return json({error:{code:'verification_unavailable',message:'暂时无法验证身份，请稍后重试。'}},503);
  }
 };
}
