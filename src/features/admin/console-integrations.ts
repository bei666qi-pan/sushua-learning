import {Pool} from 'pg';
import {isFeatureEnabled} from '@/lib/feature-flags';
let funnelPool:Pool|undefined;
import {createReportCache,type ReportReadOptions} from '../analytics/console-analytics';
import {netdataLatest,netdataPoints,umamiAverageSeconds,umamiBounceRate,umamiCount} from './observability-metrics';
const cache=createReportCache();
async function json(url:URL,init:RequestInit={}){
 const r=await fetch(url,{...init,redirect:'error',signal:AbortSignal.timeout(5000),cache:'no-store'});if(!r.ok)throw Error('integration_unavailable');
 const declared=Number(r.headers.get('content-length'));if(declared>1024*1024){await r.body?.cancel();throw Error('integration_response_too_large');}
 const reader=r.body?.getReader();if(!reader)throw Error('integration_unavailable');let length=0;const chunks:Uint8Array[]=[];
 try{while(true){const next=await reader.read();if(next.done)break;length+=next.value.length;if(length>1024*1024)throw Error('integration_response_too_large');chunks.push(next.value);}return JSON.parse(Buffer.concat(chunks).toString('utf8'));}finally{void reader.cancel().catch(()=>{});}
}
export async function readUmami(days:number,options:ReportReadOptions={}){
 const base=process.env.UMAMI_URL,website=process.env.UMAMI_WEBSITE_ID,token=process.env.UMAMI_QUERY_TOKEN;
 if(!base||!website||!token)throw Error('not_configured');
 return cache.read('umami:'+days,async()=>{
  const endAt=Date.now(),startAt=Math.floor((endAt+28800000)/86400000)*86400000-28800000-(days-1)*86400000;
  const get=(suffix:string)=>json(new URL(`/api/websites/${encodeURIComponent(website)}/${suffix}${suffix.includes('?')?'&':'?'}startAt=${startAt}&endAt=${endAt}`,base),{headers:{authorization:`Bearer ${token}`}});
  const [stats,referrers,pages,events,series]=await Promise.all([get('stats'),get('metrics?type=referrer'),get('metrics?type=path'),get('metrics?type=event'),get(`pageviews?unit=${days>1?'day':'hour'}`).catch(()=>null)]);
  let funnel:unknown=null;let funnels:Record<string,unknown>={};let funnelState='not_connected';
  if(process.env.UMAMI_REPORT_DATABASE_URL){try{
   funnelPool??=new Pool({connectionString:process.env.UMAMI_REPORT_DATABASE_URL,max:1,connectionTimeoutMillis:5000,statement_timeout:5000});
   const branches=await funnelPool.query("SELECT path,sushua_analytics.funnel_v2($1,$2,$3,path) AS data FROM unnest(ARRAY['upload','classroom','public_bank']) AS path",[website,new Date(startAt),new Date(endAt)]);
   funnels=Object.fromEntries(branches.rows.map((r:{path:string;data:unknown})=>[r.path,r.data]));funnel=funnels.upload;funnelState='ready';
  }catch{funnelState='unavailable';}}
  let conversionFunnels:Record<string,unknown>={},conversionFunnelState='not_connected';
  if(funnelPool){try{
   const branches=await funnelPool.query("SELECT path,sushua_analytics.funnel_v3($1,$2,$3,path) AS data FROM unnest(ARRAY['upload','classroom','public_bank']) AS path",[website,new Date(startAt),new Date(endAt)]);
   conversionFunnels=Object.fromEntries(branches.rows.map((r:{path:string;data:unknown})=>[r.path,r.data]));conversionFunnelState='ready';
  }catch{conversionFunnelState='unavailable';}}
  let starterFunnel:unknown=null,starterFunnelState='not_connected';
  if(funnelPool&&isFeatureEnabled('starter_home')){try{
   starterFunnel=(await funnelPool.query('SELECT sushua_analytics.starter_funnel_v1($1,$2,$3) AS data',[website,new Date(startAt),new Date(endAt)])).rows[0]?.data;
   starterFunnelState=Array.isArray(starterFunnel)?'ready':'unavailable';
  }catch{starterFunnelState='unavailable';}}
  const pageviews=umamiCount(stats?.pageviews),visitors=umamiCount(stats?.visitors),visits=umamiCount(stats?.visits),bounces=umamiCount(stats?.bounces),totaltime=umamiCount(stats?.totaltime);
  const entryLabels:Record<string,string>={discovery_entry_chatgpt:'公开页访问 · ChatGPT',discovery_entry_claude:'公开页访问 · Claude',discovery_entry_perplexity:'公开页访问 · Perplexity',discovery_entry_other:'公开页访问 · 其他来源',discovery_entry_unknown:'公开页访问 · 来源未知'};
  const displayedEvents=Array.isArray(events)?events.map((event:{x?:string})=>({...event,x:entryLabels[event.x??'']??event.x})):events;
  return {stats:{...stats,pageviews:pageviews??stats?.pageviews,visitors:visitors??stats?.visitors,visits:visits??stats?.visits,bounces:bounces??stats?.bounces,totaltime:totaltime??stats?.totaltime,visitDurationSeconds:umamiAverageSeconds(stats?.totaltime,stats?.visits),bounceRate:umamiBounceRate(stats?.bounces,stats?.visits)},referrers,pages,events:displayedEvents,series,funnel,funnels,funnelState,conversionFunnels,conversionFunnelState,starterFunnel,starterFunnelState,funnelWindowMinutes:1440,source:'umami',asOf:new Date(endAt).toISOString(),from:new Date(startAt).toISOString()};
 },300000,options);
}
export async function readNetdata(options:ReportReadOptions={}){
 const base=process.env.NETDATA_URL;if(!base)throw Error('not_configured');
 return cache.read('netdata',async()=>{
  const headers:Record<string,string>={};if(process.env.NETDATA_TOKEN)headers.authorization=`Bearer ${process.env.NETDATA_TOKEN}`;
  const charts=['system.cpu','system.ram','system.memory_full_pressure'];
  const values=await Promise.allSettled(charts.map(chart=>json(new URL(`/api/v1/data?chart=${chart}&after=-300&points=60&format=json`,base),{headers})));
  if(values.every(x=>x.status==='rejected'))throw Error('integration_unavailable');
  return {charts:values.map((v,i)=>({chart:charts[i],state:v.status==='fulfilled'?'ready':'unavailable',data:v.status==='fulfilled'?v.value:null,latest:v.status==='fulfilled'?netdataLatest(v.value):null,points:v.status==='fulfilled'?netdataPoints(v.value):[]})),asOf:new Date().toISOString(),source:'netdata'};
 },60000,options);
}
