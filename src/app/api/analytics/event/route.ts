import {isInternalObservation} from '@/features/admin/observation';
import {safeTrackingEvent,createReportCache} from '@/features/analytics/console-analytics';import {consoleRead} from '@/features/admin/console-server';
export const runtime='nodejs';const cache=createReportCache();let active=0;
export async function POST(request:Request){
 const origin=process.env.ANALYTICS_APP_URL??process.env.APP_URL;if(!origin||request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site')return new Response(null,{status:403});
 if(active>=4||!process.env.UMAMI_URL||!process.env.UMAMI_WEBSITE_ID)return new Response(null,{status:204});
 if(Number(request.headers.get('content-length'))>1024||!request.headers.get('content-type')?.startsWith('application/json'))return new Response(null,{status:400});
 try{if(await isInternalObservation(request))return new Response(null,{status:204});}catch{return new Response(null,{status:204});}
 active++;let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
 try{
  reader=request.body?.getReader();if(!reader)return new Response(null,{status:400});let size=0;const chunks:Uint8Array[]=[];const deadline=AbortSignal.timeout(3000);deadline.addEventListener('abort',()=>{void reader?.cancel().catch(()=>{});},{once:true});
  while(true){deadline.throwIfAborted();const part=await reader.read();deadline.throwIfAborted();if(part.done)break;size+=part.value.length;if(size>1024)return new Response(null,{status:400});chunks.push(part.value);}
  const event=safeTrackingEvent(JSON.parse(Buffer.concat(chunks).toString()));if(!event)return new Response(null,{status:400});
  const settings=await cache.read('settings',()=>consoleRead('settings',{days:1,page:1,state:'',type:''}),60000);if(!settings.analyticsEnabled)return new Response(null,{status:204});
  const payload={website:process.env.UMAMI_WEBSITE_ID,hostname:new URL(origin).hostname,url:event.url,referrer:event.referrer,language:'zh-CN',data:{source:event.source},...(event.name==='pageview'?{}:{name:event.name})};
  // Only a trusted gateway may set X-Real-IP. Never forward a client-supplied
  // forwarding chain, cookies, credentials or business identifiers to Umami.
  const headers:Record<string,string>={'content-type':'application/json','user-agent':request.headers.get('user-agent')??'Mozilla/5.0'};
  if(process.env.ANALYTICS_TRUST_PROXY==='true'){const ip=request.headers.get('x-real-ip');if(ip&&/^[a-fA-F0-9:.]{3,45}$/.test(ip))headers['x-forwarded-for']=ip;}
  const r=await fetch(new URL('/api/send',process.env.UMAMI_URL),{method:'POST',headers,body:JSON.stringify({type:'event',payload}),signal:AbortSignal.timeout(2000),redirect:'error'});await r.body?.cancel();
 }catch{}finally{active--;void reader?.cancel().catch(()=>{});}
 return new Response(null,{status:204});
}
