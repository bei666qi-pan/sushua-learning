import {withRequestLanguage} from '@/i18n/generation';
import {resultText} from '@/features/energy/usage-v2';
import {directEnergy} from '@/features/energy/direct';
import type {CurrentIdentity} from '@/features/auth/current-identity';
import {siteEnergyUnlimited} from '@/features/energy/server';
import {withCapacityBoundary} from '@/features/capacity/server';
import {budgetState,recordUsage} from '@/lib/deepseek';
import {createQuestionDetectionHandler} from '@/features/uploads/question-detection-api';
import {DETECT_QUESTIONS_PROMPT} from '@/features/uploads/question-detection';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {readAiControl} from '@/features/ai/ai-control';
import {routedChatCompletion} from '@/features/ai/chat-transport';
import {allow,clientIp} from '@/lib/ratelimit';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=120;
async function capacityPost(request:Request){
 const origin=new URL(process.env.APP_URL??request.url).origin;
 if(request.headers.get('origin')!==origin)return Response.json({error:'请从速刷页面进行原题识别。'},{status:403});
 if(!await allow('question-detection-ip:'+clientIp(request),30,60000))return Response.json({error:'识别请求较多，请稍后重试。'},{status:429});
 let cookie:string|undefined,identity:CurrentIdentity|undefined;
 const input=await request.clone().json().catch(()=>null);let energy:ReturnType<typeof directEnergy>|undefined;
 const deadline=AbortSignal.any([request.signal,AbortSignal.timeout(85000)]);
 try{
 const response=await createQuestionDetectionHandler({authorize:async()=>{
  identity=await getCurrentIdentityServer().resolve(request);if(identity.kind==='guest')cookie=identity.setCookie;
  await getPostgresServerRuntime().withTenant({learnerId:identity.learnerId},tx=>requireSiteOrTaskConsent(tx,identity!.learnerId,undefined));
  if(!await allow('question-detection:'+identity.learnerId,120,3600000))throw Error('rate_limited');
 },ai:async text=>{
  energy??=directEnergy(request,'question-detection','document',Math.ceil((typeof input?.text==='string'?input.text.length:1)/1000),JSON.stringify(input),identity,[typeof input?.text==='string'?input.text:'']);
  const budget=await energy.prepare();
  return energy.run(async()=>{
  deadline.throwIfAborted();
  if(budgetState().broken&&!await siteEnergyUnlimited())throw Error('budget_exceeded');
  const control=readAiControl('legacy.extract',4096,20000);
  if(!await allow('question-detection-hour',120,3600000))throw Error('rate_limited');
  const {response:res,provider,model}=await routedChatCompletion({env:process.env,body:{messages:[{role:'system',content:DETECT_QUESTIONS_PROMPT},{role:'user',content:JSON.stringify({document:text})}],max_completion_tokens:budget?.maxOutputTokens??control.maxOutputTokens,temperature:0},timeoutMs:control.timeoutMs,signal:deadline});
  if(!res.ok)throw Error('ai_unavailable');
  const data=await res.json();if(data.usage)recordUsage({...data.usage,provider,model});const choice=data.choices?.[0];
  if(choice?.finish_reason!=='stop'||typeof choice.message?.content!=='string')throw Error('incomplete_ai_response');
  return choice.message.content;
  });
 }})(request);
 const result=await response.clone().json().catch(()=>null);await energy?.finish(response.ok&&result?.reason!=='ai_unavailable'&&result?.status!=='unknown',undefined,resultText(result));
 if(cookie)response.headers.set('set-cookie',cookie);return response;
 }catch(error){await energy?.finish(false);throw error;}
}

export const POST=withRequestLanguage(withCapacityBoundary(capacityPost));
