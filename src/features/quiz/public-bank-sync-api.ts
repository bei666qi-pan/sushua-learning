import type {CurrentIdentity} from '@/features/auth/current-identity';
import type {Bank,Question} from '@/lib/types';
import {readCourseBody} from '@/features/courses/request-body';
import {validId} from '@/features/continuity/model';

type Dependencies={
 enabled:()=>boolean;
 identity:(request:Request)=>Promise<CurrentIdentity|undefined>;
 bank:(slug:string)=>Bank|undefined;
 questions:(bankId:number)=>Question[];
 read:(learner:string,bank:Bank,questions:Question[])=>Promise<unknown>;
 history:(learner:string,bank:Bank,cursor:number)=>Promise<unknown>;
 write:(learner:string,bank:Bank,questions:Question[],input:unknown)=>Promise<unknown>;
 origin?:(request:Request)=>string;
};

export function createPublicBankProgressHandler(deps:Dependencies){
 return async function handle(request:Request,slug:string){
  let cookie:string|undefined;
  const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:{'cache-control':'private, no-store',...(cookie?{'set-cookie':cookie}:{})}});
  if(!deps.enabled())return reply({error:{code:'not_found',message:'暂时无法同步题库。'}},404);
  try{
   if(!slug||slug.length>200)throw Error('invalid_request');
   const bank=deps.bank(slug);if(!bank||bank.visibility!=='public')throw Error('not_found');
   const expected=request.headers.get('x-expected-learner-id');if(!validId(expected))throw Error('learner_changed');
   const identity=await deps.identity(request);
   if(!identity||expected!==identity.learnerId)throw Error('learner_changed');
   if(identity.kind==='guest')cookie=identity.setCookie;
   if(request.method==='GET'){
    const url=new URL(request.url);
    if(url.searchParams.get('history')==='1')return reply({data:await deps.history(identity.learnerId,bank,Number(url.searchParams.get('cursor')??0))});
    return reply({data:await deps.read(identity.learnerId,bank,deps.questions(bank.id))});
   }
   if(request.method!=='POST')throw Error('invalid_request');
   if(request.headers.get('origin')!==(deps.origin?.(request)??new URL(process.env.APP_URL??request.url).origin))return reply({error:{code:'forbidden',message:'请从速刷页面操作。'}},403);
   const input=JSON.parse((await readCourseBody(request,1200000)).toString('utf8'));
   return reply({data:await deps.write(identity.learnerId,bank,deps.questions(bank.id),input)});
  }catch(error){
   const code=error instanceof SyntaxError?'invalid_request':error instanceof Error?error.message:'';
   const status=code==='not_found'?404:code==='learner_changed'||code==='source_changed'||code==='idempotency_conflict'||code==='learning_data_deletion_pending'||code==='data_cleared'?409:code==='invalid_request'?400:503;
   const message=code==='learner_changed'?'学习身份已变化，请重新打开。':code==='source_changed'?'题库内容已变化，原有作答仍保留。':code==='idempotency_conflict'?'本次同步内容已变化，请重新核对。':code==='learning_data_deletion_pending'?'学习数据正在清理，请稍后再试。':code==='data_cleared'?'学习数据已清理，请重新打开题库。':code==='invalid_request'?'作答内容暂时无法同步。':code==='not_found'?'题库暂不可用。':'暂时无法同步，本机作答仍保留。';
   return reply({error:{code:status===503?'unavailable':code,message}},status);
  }
 };
}
