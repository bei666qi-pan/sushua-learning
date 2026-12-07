'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {ANALYTICS_SOURCES,safeAnalyticsSource,safeTrackingEvent,type AnalyticsSource} from './console-analytics';
import {discoveryArrival} from './ai-referral';
const delivered=new Set<string>();let enabled:boolean|undefined;
type Event=NonNullable<ReturnType<typeof safeTrackingEvent>>;
const pending:Array<{event:Event;key?:string}>=[];
export function setAnalyticsEnabled(value:boolean){enabled=value;const queued=pending.splice(0);if(value)for(const item of queued)send(item.event,item.key);}
function privateBrowser(){if(typeof navigator==='undefined')return false;return navigator.doNotTrack==='1'||(navigator as Navigator&{globalPrivacyControl?:boolean}).globalPrivacyControl===true;}
function learningSource(search:string, referrer:string, pathname:string):AnalyticsSource{
 const explicit=new URLSearchParams(search).get('source'), arrival=discoveryArrival(search,referrer);
 const source=ANALYTICS_SOURCES.includes(explicit as AnalyticsSource)?explicit:(['chatgpt','claude','perplexity'].includes(arrival)?arrival:null);
 try{if(source){sessionStorage.setItem('sushua:learning-source',source);return source as AnalyticsSource;}const saved=sessionStorage.getItem('sushua:learning-source');return saved?safeAnalyticsSource(saved):pathname.startsWith('/discover/')?arrival:'direct';}catch{return source?safeAnalyticsSource(source):pathname.startsWith('/discover/')?arrival:'direct';}
}
function eventFor(name:string):Event|null{
 if(typeof window==='undefined'||privateBrowser())return null;
 const current=window.location??(typeof location==='undefined'?undefined:location);if(!current)return null;
 const referrer=typeof document==='undefined'?'':document.referrer;
 return safeTrackingEvent({name,path:current.pathname,referrer,source:learningSource(current.search??'',referrer,current.pathname)});
}
/** Record the entry before releasing early actions, including direct bank landings. */
export async function observeAnalyticsPage(value:boolean,signal?:AbortSignal){
 if(!value){setAnalyticsEnabled(false);return;}
 const event=eventFor('pageview');if(event)await send(event);
 if(typeof window!=='undefined'&&window.location.pathname.startsWith('/discover/')&&!privateBrowser()){
  const arrival=discoveryArrival(window.location.search,document.referrer),key='sushua:discovery-entry:v1';
  let recorded=false;try{recorded=sessionStorage.getItem(key)==='1';if(!recorded)sessionStorage.setItem(key,'1');}catch{}
  if(!recorded){const entry=eventFor(`discovery_entry_${arrival}`);if(entry)await send(entry);}
 }
 if(!signal?.aborted)setAnalyticsEnabled(true);
}
/** Best effort only; observation never blocks a business operation. */
export function trackLearningEvent(name:string,key?:string){
 if(enabled===false)return;const event=eventFor(name);if(!event)return;
 if(enabled===undefined){if(pending.length<32)pending.push({event,key});return;}
 void send(event,key);
}
async function send(event:Event,key?:string){
 if(privateBrowser())return;
 const identity=key?`${event.name}:${key}`:null;if(identity&&delivered.has(identity))return;
 if(identity){if(delivered.size>=500)delivered.delete(delivered.values().next().value!);delivered.add(identity);}
 try{await fetch('/api/analytics/event',{method:'POST',credentials:'same-origin',keepalive:true,headers:{'content-type':'application/json'},body:JSON.stringify({...event,path:event.url}),signal:AbortSignal.timeout(3000)});}catch{/* Observation must not reject the user's action. */}
}
