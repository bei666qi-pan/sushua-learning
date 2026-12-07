import {parseActivity,type ActivityPulse} from './activity';
import type {CurrentIdentity} from '../auth/current-identity';
import {parseBankObservation,type BankObservation} from './bank-observation';
export const FEEDBACK_CATEGORIES=['使用问题','功能建议','其他意见','数据问题'] as const;
export type FeedbackInput={id:string;category:string;message:string;contact:string};
export function parseFeedback(value:unknown):FeedbackInput{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('feedback_invalid');
 const body=value as Record<string,unknown>;
 if(Object.keys(body).sort().join(',')!=='category,contact,id,message'
  ||typeof body.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.id)
  ||typeof body.category!=='string'||!FEEDBACK_CATEGORIES.some(value=>value===body.category)
  ||typeof body.message!=='string'||body.message.trim().length<5||body.message.length>3000
  ||typeof body.contact!=='string'||body.contact.length>120)throw new Error('feedback_invalid');
 return {id:body.id,category:body.category,message:body.message.trim(),contact:body.contact.trim()};
}
export function createEngagementHandler(input:{kind:'activity'|'bank-activity'|'feedback';enabled:boolean;origin?:string;
 exclude?:(request:Request)=>Promise<boolean>;
 identity?:{resolve(request:Request):Promise<CurrentIdentity>;resolveExisting?(request:Request):Promise<CurrentIdentity|undefined>};
 save?:(identity:CurrentIdentity,body:FeedbackInput|ActivityPulse|BankObservation|undefined,request:Request)=>Promise<unknown>;
}){
 return async(request:Request)=>{
  if(!input.enabled)return reply(404,'not_found');
  if(request.method!=='POST')return reply(405,'method_not_allowed');
  let origin:string;try{origin=new URL(input.origin??'').origin;}catch{return reply(503,'unavailable');}
  if(request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site')return reply(403,'forbidden');
  if(!request.headers.get('content-type')?.startsWith('application/json'))return reply(415,'invalid_request');
  let body:FeedbackInput|ActivityPulse|BankObservation|undefined;
  try{
   const reader=request.body?.getReader();if(!reader)throw new Error();
   let length=0;const chunks:Uint8Array[]=[];
   try{while(true){const chunk=await reader.read();if(chunk.done)break;length+=chunk.value.byteLength;if(length>16000){await reader.cancel();throw new Error();}chunks.push(chunk.value);}}finally{reader.releaseLock();}
   const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   if(input.kind==='feedback')body=parseFeedback(value);
   else if(input.kind==='bank-activity')body=parseBankObservation(value);
   else body=parseActivity(value);
  }catch{return reply(400,'invalid_request');}
  if(!input.identity||!input.save)return reply(503,'unavailable');
  let identity:CurrentIdentity|undefined;
  try{
   if(input.kind!=='feedback'&&await input.exclude?.(request))return new Response(null,{status:204,headers:{'cache-control':'private, no-store',vary:'Cookie'}});
   identity=input.kind!=='feedback'&&input.identity.resolveExisting?await input.identity.resolveExisting(request):await input.identity.resolve(request);
   if(!identity)return new Response(null,{status:204,headers:{'cache-control':'private, no-store',vary:'Cookie'}});
   if(input.kind==='bank-activity'&&body&&'learnerId' in body&&body.learnerId!==identity.learnerId)return reply(409,'identity_changed');
   const expected=request.headers.get('x-expected-learner-id');
   if(expected&&expected!==identity.learnerId)return reply(409,'learner_changed');
   const result=await input.save(identity,body,request);
   return cookie(Response.json({data:result??{accepted:true},...(input.kind==='feedback'?{meta:{learner_id:identity.learnerId}}:{})},{status:200,headers:{'cache-control':'private, no-store',vary:'Cookie'}}));
  }catch(error){
   const code=error instanceof Error?error.message:'';
   return cookie(reply(code==='feedback_rate_limited'?429:code==='feedback_conflict'?409:503,code==='feedback_rate_limited'?'feedback_rate_limited':code==='feedback_conflict'?'feedback_conflict':'unavailable'));
  }
  function cookie(response:Response){if(identity?.kind==='guest')response.headers.set('set-cookie',identity.setCookie);return response;}
 };
}
function reply(status:number,code:string){return Response.json({error:{code}},{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});}
