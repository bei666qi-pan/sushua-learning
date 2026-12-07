export type ActivityPulse={tabId:string;path:string;visible:boolean;active:boolean;sequence:number};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const pathPattern=/^\/((home|classroom|courses|upload|explore|b|reviews|wrong-questions|workspace|workspaces|study|practice|library|learn|bank|quiz|flashcards|account|login|feedback)(\/:id)?)?$/;
export function activityPath(path:string):string|null{
 const parts=path.split('?')[0].split('/').filter(Boolean);
 const safe=parts.length?'/'+parts[0]+(parts.length>1?'/:id':''):'/';
 return pathPattern.test(safe)?safe:null;
}
export function parseActivity(value:unknown):ActivityPulse|undefined{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_activity');
 const v=value as Record<string,unknown>;
 if(!Object.keys(v).length)return undefined; // Older deployed clients remain compatible.
 if(Object.keys(v).sort().join(',')!=='active,path,sequence,tabId,visible'||typeof v.tabId!=='string'||!uuid.test(v.tabId)
 ||!Number.isSafeInteger(v.sequence)||Number(v.sequence)<1
 ||typeof v.path!=='string'||!pathPattern.test(v.path)||typeof v.visible!=='boolean'||typeof v.active!=='boolean'||v.active&&!v.visible)throw Error('invalid_activity');
 return v as ActivityPulse;
}
/** Separate visible presence from recent interaction; one tab token per mounted document. */
export function startActivityTracking(input:{tabId:string;path:string;nextSequence?:()=>number;send:(pulse:ActivityPulse)=>Promise<unknown>;window:Pick<Window,'addEventListener'|'removeEventListener'>;document:Pick<Document,'visibilityState'|'addEventListener'|'removeEventListener'>;now?:()=>number;interval?:typeof setInterval;clear?:typeof clearInterval}){
 const now=input.now??Date.now;
 let lastInteraction=now();
 let inFlight=0;
 let pendingVisible=false;
 let pageHidden=false;
 let stopped=false;
 let sequence=0;
 const isVisible=()=>!pageHidden&&input.document.visibilityState==='visible';
 const pulse=async()=>{
  const visible=isVisible();
  if(stopped)return;
  if(inFlight&&visible){
   pendingVisible=true;
   return;
  }
  pendingVisible=false;
  inFlight++;
  try{
   await input.send({tabId:input.tabId,path:input.path,visible,
    sequence:input.nextSequence?.()??++sequence,active:visible&&now()-lastInteraction<=60000});
  }catch{
   // Observation must not block learning.
  }finally{
   inFlight--;
   if(!inFlight&&pendingVisible)void pulse();
  }
 };
 const interaction=()=>{
  const idle=now()-lastInteraction>60000;
  lastInteraction=now();
  if(idle)void pulse();
 };
 const visibility=()=>{
  if(isVisible())lastInteraction=now();
  void pulse();
 };
 const pagehide=()=>{pageHidden=true;void pulse();};
 const pageshow=()=>{pageHidden=false;visibility();};
 const events=['pointerdown','keydown','scroll','touchstart'] as const;
 for(const event of events)input.window.addEventListener(event,interaction,{passive:true});
 input.window.addEventListener('pagehide',pagehide);
 input.window.addEventListener('pageshow',pageshow);
 input.window.addEventListener('sushua:identity-ready',visibility);
 input.document.addEventListener('visibilitychange',visibility);
 const timer=(input.interval??setInterval)(()=>{if(isVisible())void pulse();},15000);
 void pulse();
 return()=>{
  stopped=true;
  (input.clear??clearInterval)(timer);
  input.document.removeEventListener('visibilitychange',visibility);
  input.window.removeEventListener('pagehide',pagehide);
  input.window.removeEventListener('pageshow',pageshow);
  input.window.removeEventListener('sushua:identity-ready',visibility);
  for(const event of events)input.window.removeEventListener(event,interaction);
 };
}
