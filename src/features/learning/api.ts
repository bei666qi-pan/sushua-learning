import {parseNoteSettings} from '../courses/progressive-model';
import {isQuestionMode} from './question-mode';
import {capacityResponse} from '@/features/capacity/server';
import type {createLearningPreparation} from './preparation';
import {isGenerationDifficulty} from '../generation/difficulty';
import {COUNT_MAX,isGenerationIntent,requestedCount} from './generation-intent';
import {isGenerationStrategy,resolveGenerationStrategy} from './generation-strategy';
import type {JobDispatcher} from '../jobs/job-dispatcher';
type Identity={kind:'guest';learnerId:string;setCookie:string}|{kind:'user';learnerId:string;userId:string};
type Preparations=Pick<ReturnType<typeof createLearningPreparation>,'ensure'|'read'|'retry'> & Partial<Pick<ReturnType<typeof createLearningPreparation>,'tick'|'continueGeneration'|'useMaterial'>>;
export function createLearningHandler(input:{enabled:boolean;publicOrigin?:string;identity?:{resolve(request:Request):Promise<Identity>};preparations?:Preparations;dispatcher?:Pick<JobDispatcher,'dispatch'>}){
 return async(request:Request,workspaceId:string)=>{
  const requestStarted=performance.now();
  const fail=(status:number,code:string,message:string)=>Response.json({error:{code,message}},{status});
  if(!input.enabled)return fail(404,'not_found','此功能暂未开放');
  if(!uuid(workspaceId))return fail(400,'invalid_request','资料标识无效');
  const mutating=request.method==='POST';
  if(mutating&&(request.headers.get('origin')!==new URL(input.publicOrigin??request.url).origin||request.headers.get('sec-fetch-site')==='cross-site'))return fail(403,'origin_not_allowed','请求来源无效');
  let body:Record<string,unknown>={};let documentVersionId:string|undefined;
  if(mutating){try{body=await request.json();}catch{return fail(400,'invalid_request','请求格式无效');}
   if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['documentVersionId','difficulty','retry','intent','count','strategy','documentKind','continue','requestKey','useMaterial','questionMode','generateQuestions','generateNotes','noteSettings'].includes(k))||!uuid(body.documentVersionId)||(body.difficulty!==undefined&&!isGenerationDifficulty(body.difficulty))||(body.retry!==undefined&&body.retry!==true)||(body.intent!==undefined&&!isGenerationIntent(body.intent))||(body.questionMode!==undefined&&!isQuestionMode(body.questionMode))||(body.strategy!==undefined&&!isGenerationStrategy(body.strategy))||(body.intent==='count'&&body.count===undefined)||(body.count!==undefined&&(body.intent!=='count'||!Number.isInteger(body.count)||Number(body.count)<1||Number(body.count)>COUNT_MAX)))return fail(400,'invalid_request','整理设置无效');
   if(['generateQuestions','generateNotes'].some(key=>body[key]!==undefined&&typeof body[key]!=='boolean')||body.generateQuestions===false&&body.generateNotes!==true||body.noteSettings!==undefined&&body.generateNotes!==true||body.documentKind==='questions'&&(body.generateQuestions===false||body.generateNotes===true))return fail(400,'invalid_request','请选择有效的整理内容');
   if(body.noteSettings!==undefined){try{body.noteSettings=parseNoteSettings(body.noteSettings);}catch{return fail(400,'invalid_request','笔记设置无效');}}
   if(body.documentKind!==undefined&&!['questions','material'].includes(String(body.documentKind)))return fail(400,'invalid_request','资料类型无效');
   if(body.continue!==undefined&&(body.continue!==true||typeof body.requestKey!=='string'||body.requestKey.length<1||body.requestKey.length>200||body.retry))return fail(400,'invalid_request','出题设置无效');
   if(body.useMaterial!==undefined&&(body.useMaterial!==true||Object.keys(body).some(k=>!['documentVersionId','useMaterial'].includes(k))))return fail(400,'invalid_request','用途切换请求无效');
   documentVersionId=body.documentVersionId;
  }else{documentVersionId=new URL(request.url).searchParams.get('document')??undefined;if(documentVersionId&&!uuid(documentVersionId))return fail(400,'invalid_request','资料标识无效');}
  if(!input.identity||!input.preparations)return fail(503,'unavailable','整理服务暂不可用');
  const current=await input.identity.resolve(request);const actor={learnerId:current.learnerId,workspaceId};
  const expected=request.headers.get('x-expected-learner-id');if(expected&&expected!==current.learnerId)return fail(409,'learner_changed','学习身份已变化，请切回原账号。');
  const cookie=(r:Response)=>{if(current.kind==='guest')r.headers.set('set-cookie',current.setCookie);r.headers.set('cache-control','no-store');r.headers.set('server-timing',`app;dur=${(performance.now()-requestStarted).toFixed(2)},clock;desc="${Date.now()}"`);return r;};
  try{
   const intent=isGenerationIntent(body.intent)?body.intent:'round';
   const strategy=resolveGenerationStrategy(body.strategy);
   if(body.useMaterial&&!input.preparations.useMaterial)return cookie(fail(503,'learning_unavailable','用途切换服务暂不可用，请稍后重试。'));
   const data=mutating?body.useMaterial&&input.preparations.useMaterial?await input.preparations.useMaterial(actor,documentVersionId!):body.continue&&input.preparations.continueGeneration?await input.preparations.continueGeneration(actor,documentVersionId!,{requestKey:String(body.requestKey),count:Number(body.count??10),...(isQuestionMode(body.questionMode)?{questionMode:body.questionMode}:{}),...(body.strategy?{strategy:body.strategy}:{}),...(isGenerationDifficulty(body.difficulty)?{difficulty:body.difficulty}:{})}):body.retry?await input.preparations.retry(actor,documentVersionId!):await input.preparations.ensure(actor,documentVersionId!,isGenerationDifficulty(body.difficulty)?body.difficulty:3,{intent,strategy,...(typeof body.generateQuestions==='boolean'?{generateQuestions:body.generateQuestions}:{}),...(typeof body.generateNotes==='boolean'?{generateNotes:body.generateNotes}:{}),...(body.noteSettings?{noteSettings:body.noteSettings as ReturnType<typeof parseNoteSettings>}:{}),...(isQuestionMode(body.questionMode)?{questionMode:body.questionMode}:{}),...(body.documentKind?{documentKind:body.documentKind as 'questions'|'material'}:{}),...(intent==='count'?{count:requestedCount(intent,body.count)}:{})}):await input.preparations.read(actor,documentVersionId);
   // POST 写入 waiting 后立刻推进：解析已完成时不必空等 worker 400ms 轮询。tick 仍一次一个 batch（总则 6），失败由 worker 轮询兜底。
   // The create-time kick can legitimately arrive before parsing is ready. Active
   // polling is also a recovery signal, so a worker restart cannot leave a ready
   // preparation in `waiting` forever. tick/dispatch are idempotent and leased.
   if(data.canRetry!==false&&(mutating||['waiting','running'].includes(data.state))&&input.dispatcher&&input.preparations.tick)void input.preparations.tick(input.dispatcher).catch(()=>{});
   return cookie(Response.json({data,meta:{learnerId:current.learnerId}},{status:mutating?202:200}));}
  catch(error){const overload=capacityResponse(error);if(overload)return cookie(overload);const code=error instanceof Error?error.message:'';if(code==='question_generation_outcome_unknown')return cookie(fail(409,code,'上次生成结果待确认，暂不重复提交。请先核对生成结果。'));if(code==='learning_purpose_change_not_allowed')return cookie(fail(409,code,'当前任务不能更改用途，请重新上传文件。'));if(code==='learning_no_more_content'||code==='learning_material_required')return cookie(fail(409,code,code==='learning_no_more_content'?'这份资料暂时没有更多可出的题，可补充资料后继续。':'原题题库暂不支持继续出题。'));return cookie(fail(code==='learning_not_found'?404:code==='ai_consent_required'?403:503,code==='learning_not_found'?code:'learning_unavailable',code==='ai_consent_required'?'请先完成 AI 使用授权':code==='learning_not_found'?'未找到这份资料的整理记录':'暂时无法读取整理状态，资料与进度会保留。'));}
 };
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
