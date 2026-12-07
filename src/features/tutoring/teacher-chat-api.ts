import {readCourseBody} from '@/features/courses/request-body';
import {energyErrorResponse} from '@/features/energy/server';
import {capacityResponse} from '@/features/capacity/server';
import {withCapacityWait} from '@/features/capacity/wait';
import type {TeacherEvent} from './teacher-stream';
export type TeacherMessage={role:'user'|'assistant';content:string};
export function createTeacherChatHandler(input:{authorize:(messages:TeacherMessage[])=>Promise<void>;answer:(messages:TeacherMessage[])=>Promise<string>;stream?:(messages:TeacherMessage[],signal:AbortSignal)=>AsyncIterable<TeacherEvent>;record?:(event:{surface:string;code:string;state:string})=>void}){
 return async(request:Request)=>{
  const error=(status:number,message:string,code?:string)=>Response.json({error:{message,...(code?{code}:{})}},{status,headers:{'cache-control':'no-store'}});
  let messages:TeacherMessage[];
  try{
   const raw=(await readCourseBody(request,64000)).toString('utf8');if(raw.length>16000)throw Error();
   const body=JSON.parse(raw);const rows=body.messages;
   if(!Array.isArray(rows)||rows.length<1||rows.length>11||rows.length%2!==1||Object.keys(body).some(k=>k!=='messages'))throw Error();
   if(rows.some((m,i)=>!m||m.role!==(i%2===0?'user':'assistant')||typeof m.content!=='string'||!m.content.trim()||m.content.length>(m.role==='assistant'?12000:2000)||Object.keys(m).some(k=>!['role','content'].includes(k))))throw Error();
   messages=rows.map(m=>({role:m.role,content:m.content.trim()}));
  }catch{return error(400,'请发送 2000 字以内的学习问题。');}
  try{
   await input.authorize(messages);
   if(request.headers.get('accept')?.includes('text/event-stream')&&input.stream){
    const abort=new AbortController(),signal=AbortSignal.any([request.signal,abort.signal]);const stream=input.stream;
    const body=new ReadableStream<Uint8Array>({async start(controller){
     const emit=(event:TeacherEvent)=>{if(!signal.aborted)controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));};
     try{await withCapacityWait(async waiting=>{emit({type:'queue',waiting});},async()=>{let done=false;for await(const event of stream(messages,signal)){if(signal.aborted)break;emit(event);if(event.type==='done'){done=true;break;}}if(!done&&!signal.aborted)throw Error('teacher_provider_failed');});}
     catch(cause){if(!signal.aborted){const raw=cause instanceof Error?cause.message:'';const code=['teacher_budget_exceeded','teacher_rate_limited','teacher_timeout'].includes(raw)?raw:'teacher_provider_failed';input.record?.({surface:'teacher_chat',code,state:'failed'});emit({type:'error',code,message:code==='teacher_budget_exceeded'?'AI 额度不足，请在额度恢复后继续。':code==='teacher_rate_limited'?'提问有点密集，请稍后重试。':'回复中断了，请重新发送。'});}}
     finally{if(!signal.aborted)controller.close();}
    },cancel(){abort.abort();}});
    return new Response(body,{headers:{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-store, no-transform','x-accel-buffering':'no'}});
   }
   const reply=await input.answer(messages);
   if(!reply.trim())throw Error('empty_reply');
   return Response.json({data:{reply}},{headers:{'cache-control':'no-store'}});
  }catch(cause){
   const energy=energyErrorResponse(cause);if(energy)return energy;
   const overload=capacityResponse(cause);if(overload)return overload;
   const code=cause instanceof Error?cause.message:'';
   input.record?.({surface:'teacher_chat',code:['teacher_budget_exceeded','teacher_rate_limited','teacher_unavailable','ai_disabled','ai_consent_required'].includes(code)?code:'teacher_provider_failed',state:'failed'});
   return code==='learner_changed'?error(409,'学习身份已变化，请刷新页面。',code):
    code==='teacher_budget_exceeded'?error(402,'AI 额度不足，请在额度恢复后继续。',code):
    code==='ai_disabled'?error(503,'AI 老师已暂停，请稍后再试。已有学习内容仍可使用。',code):
    code==='ai_consent_required'?error(403,'请先完成 AI 使用授权，再开始对话。'):
    code==='teacher_rate_limited'?error(429,'提问有点密集，请稍等片刻再发送。',code):
    code==='teacher_unavailable'?error(503,'AI 老师暂时无法连接，请稍后重试。'):
    error(503,'老师暂时没有回复，请重试。文件解析不受影响。');
  }
 };
}
