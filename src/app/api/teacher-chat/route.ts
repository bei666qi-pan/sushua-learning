import {withRequestLanguage} from '@/i18n/generation';
import {reserveTextOutput} from '@/features/energy/usage-server';
import {visibleCharacters} from '@/features/energy/usage-v2';
import type {TeacherSource} from '@/features/tutoring/teacher-sources';
import type {WebCitation} from '@/features/ai/response-wire';
import {createHash,randomUUID} from 'node:crypto';
import type {TenantContext} from '@/db/postgres/runtime';
import type {TeacherEvent} from '@/features/tutoring/teacher-stream';
import {isEnergyUnlimited} from '@/features/energy/server';
import {readLibraryChatContext} from '@/features/tutoring/library-chat';
import {prepareTeacherContext} from '@/features/tutoring/teacher-context';
import {isPlatformHelpConversation} from '@/features/tutoring/platform-help';
import {citedTeacherSources} from '@/features/tutoring/teacher-sources';
import type {TeacherMessage} from '@/features/tutoring/teacher-chat-api';
import {withCapacityBoundary} from '@/features/capacity/server';
import {recordOperationalEvent} from '@/features/operations/server';
import {createMiniMaxTeacher} from '@/features/tutoring/teacher-minimax';
import {createTeacherChatHandler} from '@/features/tutoring/teacher-chat-api';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {allow,clientIp} from '@/lib/ratelimit';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=90;
async function capacityPost(request:Request){
 const origin=new URL(process.env.APP_URL??request.url).origin;
 if(request.headers.get('origin')!==origin)return Response.json({error:{message:'请从速刷页面发送问题。'}},{status:403});
 if(!await allow('teacher-ip:'+clientIp(request),10,60000))return Response.json({error:{message:'请稍等片刻再发送。'}},{status:429});
 let learnerId='',cookie:string|undefined;
 let actor:TenantContext|undefined,energyId:string|undefined,cachedReply:string|undefined;
 let usageV2=false;
 const requestKey=request.headers.get('idempotency-key')??randomUUID();
 if(!/^[a-zA-Z0-9_-]{1,100}$/.test(requestKey))return Response.json({error:{message:'请求标识无效。'}},{status:400});

 const finish=async(reply:string,complete:boolean)=>{if(actor&&energyId)await getPostgresServerRuntime().withTenant(actor,async tx=>{if(usageV2)await tx.query('SELECT energy_chat_finish_v2($1,$2,$3,$4,$5::jsonb)',[energyId,reply,visibleCharacters(reply),complete,JSON.stringify(contextRecord)]);else{await tx.query('SELECT energy_chat_finish_v1($1,$2,$3)',[energyId,reply,complete]);await tx.query('SELECT teacher_chat_context_v1($1,$2::jsonb)',[energyId,JSON.stringify(contextRecord)]);}});};
 let minimax:ReturnType<typeof createMiniMaxTeacher>;let contextRecord:{sources?:TeacherSource[];webSources?:WebCitation[];workspaceIds?:string[];receipt?:unknown}={};
 async function prepare(messages:TeacherMessage[]){
  const context=await prepareTeacherContext(messages,()=>readLibraryChatContext(getPostgresServerRuntime(),learnerId,messages.filter(m=>m.role==='user').slice(-2).map(m=>m.content).join(' '),{signal:request.signal,...(energyId?{energy:{source:'chat' as const,id:energyId}}:{})}));
  contextRecord.workspaceIds=[...new Set(context.sources.map(s=>s.workspaceId))];
  return context;
 }
 const response=await createTeacherChatHandler({record:recordOperationalEvent,authorize:async(messages)=>{
  const identity=await getCurrentIdentityServer().resolve(request);actor=identity;if(identity.kind==='guest')cookie=identity.setCookie;
  if(request.headers.get('x-expected-learner-id')&&request.headers.get('x-expected-learner-id')!==identity.learnerId)throw Error('learner_changed');
  learnerId=identity.learnerId;
  await getPostgresServerRuntime().withTenant({learnerId:identity.learnerId},tx=>requireSiteOrTaskConsent(tx,identity.learnerId,undefined));
  if(!await allow('teacher:'+identity.learnerId,10,60000))throw Error('teacher_rate_limited');
  minimax=createMiniMaxTeacher(process.env,undefined,{feature:'teacher.chat',maxOutputTokens:4096,maxReplyChars:2000,timeoutMs:60000,webSearch:!isPlatformHelpConversation(messages)});
  if(!minimax)throw Error('teacher_unavailable');
  // Token-plan calls keep bounded hourly admission; never price MiniMax as DeepSeek.
  const unlimited=await getPostgresServerRuntime().withTenant(identity,isEnergyUnlimited);
  if(!unlimited&&!await allow('teacher-minimax-hour',120,3600000))throw Error('teacher_rate_limited');
  const reservation=await getPostgresServerRuntime().withTenant(identity,async tx=>(await tx.query<{data:{id:string;reply?:string;usageVersion?:number}}>('SELECT energy_chat_begin_v2($1,$2,$3) AS data',[requestKey,createHash('sha256').update(JSON.stringify(messages)).digest('hex'),visibleCharacters(messages.at(-1)!.content)])).rows[0].data);
  energyId=reservation.id;usageV2=reservation.usageVersion===2;cachedReply=reservation.reply;if(cachedReply!==undefined)contextRecord=(await getPostgresServerRuntime().withTenant(identity,tx=>tx.query<{data:typeof contextRecord}>('SELECT teacher_chat_context_v1($1) AS data',[energyId]))).rows[0]?.data??{};
  if(usageV2&&cachedReply===undefined){
   try{
    const text=messages.at(-1)!.content;
    const budget=await reserveTextOutput({requestId:energyId!,runtime:getPostgresServerRuntime(),actor:identity},[text],Math.min(48000,Math.max(8000,visibleCharacters(text)*8)));
    minimax=createMiniMaxTeacher(process.env,undefined,{feature:'teacher.chat',maxOutputTokens:budget.maxOutputTokens,maxReplyChars:budget.maxReplyChars,timeoutMs:60000,webSearch:!isPlatformHelpConversation(messages)});
    if(!minimax)throw Error('teacher_unavailable');
    await getPostgresServerRuntime().withTenant(identity,tx=>tx.query('SELECT energy_chat_dispatch_v2($1,true)',[energyId]));
   }catch(error){await getPostgresServerRuntime().withTenant(identity,tx=>tx.query('SELECT energy_chat_dispatch_v2($1,false)',[energyId]));throw error;}
  }
 },answer:async messages=>{
  if(!minimax)throw Error('teacher_unavailable');
  if(cachedReply!==undefined)return cachedReply;
  try{const context=await prepare(messages);const result=await minimax.answer(context.system,context.messages,request.signal);const reply=result.reply;contextRecord={...contextRecord,sources:citedTeacherSources(reply,context.sources),webSources:result.webSources,receipt:{provider:result.provider,model:result.model,usage:result.usage}};await finish(reply,true);return reply;}catch(error){await finish('',false);throw error;}
 },stream:async function*(messages,signal):AsyncGenerator<TeacherEvent>{
  if(!minimax)throw Error('teacher_unavailable');
  if(cachedReply!==undefined){yield {type:'delta',text:cachedReply};if(contextRecord.sources)yield {type:'sources',sources:contextRecord.sources};if(contextRecord.webSources)yield {type:'web-sources',sources:contextRecord.webSources};yield {type:'done'};return;}
  let reply='',finished=false;
  try{const context=await prepare(messages);for await(const event of minimax.stream(context.system,context.messages,signal)){if(event.type==='delta')reply+=event.text;if(event.type==='web-sources')contextRecord.webSources=event.sources;if(event.type==='done'){contextRecord.sources=citedTeacherSources(reply,context.sources);contextRecord.receipt=event.receipt;await finish(reply,true);finished=true;yield {type:'sources',sources:contextRecord.sources};yield {type:'done'};}else yield event;}}finally{if(!finished)await finish(reply,false);}
 }})(request);
 if(cookie)response.headers.set('set-cookie',cookie);
 return response;
}

export const POST=withRequestLanguage(withCapacityBoundary(capacityPost));
