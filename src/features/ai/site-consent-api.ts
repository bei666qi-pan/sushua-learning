import type {CurrentIdentity} from '../auth/current-identity';
import type {createSiteConsentModule} from './site-consent-module';
export function createSiteConsentHandlers(input:{enabled:boolean;publicOrigin?:string;identity?:{resolve(request:Request):Promise<CurrentIdentity>};consent?:ReturnType<typeof createSiteConsentModule>;afterRead?:(identity:CurrentIdentity,request:Request)=>void}){
 async function handle(request:Request,method:'GET'|'POST'|'DELETE'){
  if(!input.enabled)return fail(404,'not_found');
  if(method!=='GET'){
   let origin:string;try{origin=new URL(input.publicOrigin??'').origin;}catch{return fail(503,'consent_unavailable');}
   if(request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site')return fail(403,'origin_not_allowed');
   if(method==='POST'){
    if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/json')return fail(415,'invalid_consent_request');
    let body:unknown;try{body=await request.json();}catch{return fail(400,'invalid_consent_request');}
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||!('accepted' in body)||body.accepted!==true)return fail(400,'explicit_site_consent_required');
   }
  }
  if(!input.identity||!input.consent)return fail(503,'consent_unavailable');
  let identity:CurrentIdentity|undefined;
  try{
   identity=await input.identity.resolve(request);
   if(method!=='GET'&&request.headers.get('x-sushua-learner-id')!==identity.learnerId)return cookie(fail(409,'learner_identity_changed'));
   const status=method==='GET'?await input.consent.read(identity):method==='POST'?await input.consent.grant(identity,true):await input.consent.revoke(identity);
   if(method==='GET')try{input.afterRead?.(identity,request);}catch{/* Observation must not affect the learning identity. */}
   return cookie(json({data:{learnerId:identity.learnerId,...status}},200));
  }catch(error){const code=error instanceof Error?error.message:'';return cookie(code==='authentication_required'||code==='account_banned'?fail(code==='account_banned'?403:401,code):fail(503,'consent_unavailable'));}
  function cookie(response:Response){if(identity?.kind==='guest')response.headers.set('set-cookie',identity.setCookie);return response;}
 }
 return {GET:(request:Request)=>handle(request,'GET'),POST:(request:Request)=>handle(request,'POST'),DELETE:(request:Request)=>handle(request,'DELETE')};
}
function json(body:unknown,status:number){return Response.json(body,{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});}
function fail(status:number,code:string){return json({error:{code,message:code==='authentication_required'?'登录已失效，请重新登录。':code==='account_banned'?'此账号已停用，请联系管理员。':status===503?'学习身份暂时无法读取，请重试':'请确认当前学习身份后重试',retryable:status===503}},status);}
