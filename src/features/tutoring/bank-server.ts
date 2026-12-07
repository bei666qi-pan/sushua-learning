import {directEnergy} from '@/features/energy/direct';
import {siteEnergyUnlimited} from '@/features/energy/server';
import {capacityResponse} from '@/features/capacity/server';
import {recordOperationalEvent} from '@/features/operations/server';
import {createHash} from 'node:crypto';
import {getBank,getDb,getQuestions,isOwner} from '@/lib/db';
import {bankQuestion,localGrade} from '@/features/quiz/study-model';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {allow,clientIp} from '@/lib/ratelimit';
import {aiConfigured,budgetState,chatOnce,recordUsage} from '@/lib/deepseek';
import {createMiniMaxTeacher} from './teacher-minimax';
import {TUTOR_MODES,type TutorMode} from './contracts';
import {tutorUuid} from './api';
import {createBankTutorStore,type BankTutorAction} from './bank-store';
import {generateTutor} from './generate';
export async function bankTutorRoute(request:Request,slug:string):Promise<Response>{
 const url=new URL(request.url),reply=(status:number,message:string,code?:string)=>Response.json({error:{message,...(code?{code}:{})}},{status,headers:{'cache-control':'no-store'}});
 if(request.method!=='GET'&&request.headers.get('origin')!==new URL(process.env.APP_URL??url.origin).origin)return reply(403,'请从速刷页面操作。');
 const bank=getBank(slug);if(!bank)return reply(404,'题库不存在。');
 if(bank.visibility==='private'&&!isOwner(bank,request.headers.get('x-owner-key')))return reply(403,'无权访问这个题库。');
 let cookie:string|undefined;
 try{
  const identity=await getCurrentIdentityServer().resolve(request);if(identity.kind==='guest')cookie=identity.setCookie;
  const expected=request.headers.get('x-expected-learner-id');if(expected&&expected!==identity.learnerId)return reply(409,'学习身份已变化，请刷新页面。');
  const raw=request.method==='GET'?null:await request.text();if(raw&&raw.length>6000)return reply(400,'请求内容过长。');
  const body=raw?JSON.parse(raw):{};
  const questionId=Number(request.method==='GET'?url.searchParams.get('questionId'):body.questionId),roundId=request.method==='GET'?url.searchParams.get('roundId'):body.roundId;
  if(!Number.isSafeInteger(questionId)||questionId<1||!tutorUuid(roundId))return reply(400,'练习信息无效。');
  const original=getQuestions(bank.id).find(q=>q.id===questionId);if(!original)return reply(404,'题目不存在。');
  const q=bankQuestion(original),contextHash=createHash('sha256').update(JSON.stringify(original)).digest('hex');
  const expectedContext=request.headers.get('x-expected-question-context');if(expectedContext&&expectedContext!==contextHash)return reply(409,'题目已变化，请刷新后重试。');
  const scope={learnerId:identity.learnerId,bankSlug:slug,questionId,roundId,contextHash};const store=createBankTutorStore(getDb());
  let data:unknown;
  if(request.method==='GET')data={items:store.list(scope),learnerId:identity.learnerId,contextHash};
  else if(request.method==='PATCH'){
   if(Object.keys(body).some(k=>!['questionId','roundId','id','answer'].includes(k))||!tutorUuid(body.id)||typeof body.answer!=='string')return reply(400,'补题答案无效。');
   data=store.answer(scope,body.id,body.answer);
  }else{
   if(Object.keys(body).some(k=>!['questionId','roundId','mode','parentId','stepId','causeCode','response'].includes(k))||!TUTOR_MODES.includes(body.mode)||body.parentId!==undefined&&!tutorUuid(body.parentId)||body.stepId!==undefined&&!/^s[1-4]$/.test(body.stepId)||body.causeCode!==undefined&&!['concept','condition','calculation','memory','method'].includes(body.causeCode))return reply(400,'辅导请求无效。');
   const key=request.headers.get('idempotency-key');if(!tutorUuid(key))return reply(400,'请求标识无效。');
   if(body.mode!=='hint'&&(!Array.isArray(body.response)||body.response.length>8||body.response.some((v:unknown)=>typeof v!=='string'||v.length>2000)))return reply(400,'请先作答，再看解析。');
   const action:BankTutorAction={mode:body.mode as TutorMode,...(body.parentId?{parentId:body.parentId}:{}),...(body.stepId?{stepId:body.stepId}:{}),...(body.causeCode?{causeCode:body.causeCode}:{}),...(body.mode!=='hint'?{response:body.response}:{})};
   await getPostgresServerRuntime().withTenant({learnerId:identity.learnerId},tx=>requireSiteOrTaskConsent(tx,identity.learnerId,undefined));
   const focus=store.focus(scope,action);
   const started=store.start(scope,key,action);
   if(started.created){
    const energy=directEnergy(request,'bank-tutor',['drill','check'].includes(action.mode)?'questions':'chat',1,JSON.stringify({scope,action}),identity,[q.stem,...q.options.map(o=>o.label),...q.answer,...(action.response??[])]);
    try{
     const replay=await energy.begin();
     if(!await siteEnergyUnlimited()&&!await allow('bank-tutor:'+identity.learnerId,60,3600000)||!await allow('bank-tutor-ip:'+clientIp(request),10,60000))throw Error('tutor_rate_limited');
     const budget=replay===undefined?await energy.prepare(16000):undefined;
     const grade=action.response?localGrade(q,action.response):undefined;
     const output:Awaited<ReturnType<typeof generateTutor>>=replay!==undefined?JSON.parse(replay):await generateTutor({mode:action.mode,question:{type:q.type,stem:q.stem,options:q.options.map(o=>({id:o.value,text:o.label})),answer:q.answer},sources:[],response:grade?{response:grade.selected,correctness:grade.correctness??'ungraded'}:undefined,focus},async(schema,input,instruction)=>{
      await energy.assert();
      const raw=await energy.run(async()=>{
      const system=instruction;
      const minimax=createMiniMaxTeacher(process.env,fetch,{feature:'legacy.explain',maxOutputTokens:budget?.maxOutputTokens??4096,maxReplyChars:budget?.maxReplyChars??16000,timeoutMs:90000,...(action.mode==='hint'?{executionOptions:{thinking:'disabled' as const,effort:'low' as const}}:{})});let content:string;
      if(minimax){if(!await siteEnergyUnlimited()&&!await allow('bank-tutor-minimax-hour',360,3600000))throw Error('tutor_rate_limited');content=(await minimax.answer(system,[{role:'user',content:JSON.stringify(input)}],request.signal,schema)).reply;}
      else{if(!aiConfigured()||(budgetState().broken&&!await siteEnergyUnlimited()))throw Error('tutor_unavailable');const result=await chatOnce(system+'输出必须符合 JSON Schema：'+JSON.stringify(schema),JSON.stringify(input),4096);if(!result)throw Error('tutor_unavailable');if(result.usage)recordUsage(result.usage);content=result.content;}
      return content;});
      if(raw===null)throw Error('tutor_generation_failed');return JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g,''));
     });
     const current=getQuestions(bank.id).find(q=>q.id===questionId);if(!current||createHash('sha256').update(JSON.stringify(current)).digest('hex')!==contextHash)throw Error('tutor_context_changed');
     await energy.finish(true,JSON.stringify(output));
     store.finish(scope,started.item.id,output);
    }catch(error){await energy.finish(false);const code=error instanceof Error&&/^(tutor|teacher|ai)_[a-z_]+$/.test(error.message)?error.message:'tutor_generation_failed';recordOperationalEvent({surface:'bank_tutor',code,state:'failed',taskId:started.item.id,learnerId:scope.learnerId});store.fail(scope,started.item.id,code);throw error;}
   }
   data={id:started.item.id,items:store.list(scope)};
  }
  const response=Response.json({data},{headers:{'cache-control':'no-store'}});if(cookie)response.headers.set('set-cookie',cookie);return response;
 }catch(error){
  const overload=capacityResponse(error);if(overload)return overload;
  const code=error instanceof Error?error.message:'';
  const messages:Record<string,string>={budget_exceeded:'AI 额度不足，请在额度恢复后继续。',teacher_budget_exceeded:'AI 额度不足，请在额度恢复后继续。',teacher_rate_limited:'AI 同时请求较多，请稍后继续。',teacher_timeout:'AI 回复超时，请稍后重试。',ai_consent_required:'请先完成 AI 使用授权。',ai_disabled:'AI 辅导已暂停，请稍后再试。',tutor_hint_unsafe:'暂未生成合适的提示，请重试。',tutor_drill_disagreement:'补题答案未通过核对，请重新生成。',tutor_grounding_unconfirmed:'讲解内容未通过核对，请重试。',tutor_answer_conflict:'补题已提交，请刷新查看结果。',tutor_rate_limited:'本小时辅导请求较多，请稍后继续。',tutor_focus_invalid:'这条讲解已变化，请重新选择。',tutor_context_changed:'题目已变化，请刷新后重试。'};
  const response=reply(code==='tutor_not_found'?404:409,messages[code]??'本次辅导未完成，请重试。',messages[code]?code:'tutor_generation_failed');if(cookie)response.headers.set('set-cookie',cookie);return response;
 }
}
