import type {WebCitation} from '@/features/ai/response-wire';
import type {TeacherSource} from './teacher-sources';
import type {TeacherMessage} from './teacher-chat-api';
import type {TeacherEvent,TeacherExpression} from './teacher-stream';

export function teacherRequestBody(messages:TeacherMessage[],context?:string) {
 let rows=messages.slice(-11).map(({role,content})=>({role,content:role==='assistant'?content.slice(0,12000):content}));
 if(context&&rows.length){const last=rows.at(-1)!;last.content=context+'\n\n'+last.content;}
 while(rows.length>1&&JSON.stringify({messages:rows}).length>16000)rows=rows.slice(2);
 return JSON.stringify({messages:rows});
}
type ChatMessage=TeacherMessage&{expression?:TeacherExpression;incomplete?:boolean;id?:string;sources?:TeacherSource[];webSources?:WebCitation[]};
type State={messages:ChatMessage[];draft:string;busy:boolean;queued:boolean;error:string;errorCode?:string};
export function shouldOfferTeacherPulse(messages:Array<{role:string;content:string;incomplete?:boolean}>,busy:boolean){
 if(busy)return false;
 let n=0;for(const message of messages)if(message.role==='assistant'&&!message.incomplete&&message.content.trim())n++;
 return n>=2;
}
export function createTeacherSession(deps:{context?:string;restore?:unknown;persist?:(value:{messages:ChatMessage[];draft:string;requestKey?:string})=>void;consent:()=>Promise<unknown>;answer:(body:string,signal:AbortSignal,onEvent?:(event:TeacherEvent)=>void,key?:string)=>Promise<string>}){
 const context=deps.context?.slice(0,1000),draftLimit=2000-(context?context.length+2:0);
 let state:State={messages:[],draft:'',busy:false,queued:false,error:''};
 let pendingKey:string|undefined;
 let pending:TeacherMessage[]|null=null,controller:AbortController|null=null;
 try{const saved=deps.restore as {messages?:ChatMessage[];draft?:string;requestKey?:string};if(saved&&Array.isArray(saved.messages)&&saved.messages.length<=41&&saved.messages.every((m,i)=>m&&m.role===(i%2?'assistant':'user')&&typeof m.content==='string'&&m.content.length<=(m.role==='assistant'?48000:2000))){state={...state,messages:saved.messages,draft:typeof saved.draft==='string'?saved.draft.slice(0,draftLimit):''};const last=state.messages.at(-1);if(last?.role==='user'||last?.incomplete){pending=state.messages.slice(0,last.role==='user'?undefined:-1);if(typeof saved.requestKey==='string'&&/^[a-f0-9-]{36}$/.test(saved.requestKey))pendingKey=saved.requestKey;state={...state,error:'上次回复未完成，可以重新发送或修改问题。',errorCode:'teacher_stopped'};}}}catch{/* Invalid browser cache never blocks a new conversation. */}
 const listeners=new Set<()=>void>();
 const update=(patch:Partial<State>)=>{state={...state,...patch};listeners.forEach(fn=>fn());try{deps.persist?.({messages:state.messages.slice(-(state.messages.length%2?41:40)),draft:state.draft,...(pendingKey?{requestKey:pendingKey}:{})});}catch{/* Browser storage may be full. */}};
 const markIncomplete=()=>state.messages.map((message,index)=>index===state.messages.length-1&&message.role==='assistant'?{...message,incomplete:true}:message);
 return {
  getSnapshot:()=>state,
  subscribe:(fn:()=>void)=>{listeners.add(fn);return()=>{listeners.delete(fn);};},
  setDraft:(draft:string)=>{if(!state.busy&&!state.error)update({draft:draft.slice(0,draftLimit)});},
  edit:()=>{if(!state.busy&&pending){update({draft:pending.at(-1)!.content,messages:pending.slice(0,-1),error:''});pending=null;}},
  cancel:()=>{controller?.abort();controller=null;update({busy:false,queued:false,...(state.busy?{messages:markIncomplete()}: {})});},
  stop:()=>{if(!controller)return;controller.abort();controller=null;update({busy:false,queued:false,messages:markIncomplete(),errorCode:'teacher_stopped',error:'已停止回复，可以重新发送或修改问题。'});},
  async send(retry=false){
   if(state.busy||(!retry&&(state.error||!state.draft.trim())))return;
   const next=retry?pending:[...state.messages,{role:'user' as const,content:state.draft.trim()}];
   if(!next)return;
   if(!retry||!pendingKey)pendingKey=crypto.randomUUID();
   const abort=new AbortController();controller=abort;pending=next;
   update({busy:true,queued:false,error:'',errorCode:undefined,messages:next,...(!retry?{draft:''}:{})});
   let partial='',expression:TeacherExpression|undefined,sources:TeacherSource[]|undefined,webSources:WebCitation[]|undefined,rafId:number=0;
   // Coalesce high-frequency token chunks into at most one React render per frame.
   const paint=()=>{rafId=0;if(controller===abort)update({messages:[...next,{role:'assistant',content:partial,...(expression?{expression}:{})}]});};
   const schedulePaint=()=>{
    if(rafId)return;
    if(typeof requestAnimationFrame==='function')rafId=requestAnimationFrame(paint);else paint();
   };
   const cancelPaint=()=>{if(rafId){cancelAnimationFrame(rafId);rafId=0;}};
   try{
    await deps.consent();if(abort.signal.aborted)return;
    const reply=await deps.answer(teacherRequestBody(next,context),abort.signal,event=>{
     if(abort.signal.aborted||controller!==abort)return;
     if(event.type==='queue')update({queued:event.waiting});
     if(event.type==='web-sources')webSources=event.sources;
     if(event.type==='sources')sources=event.sources;
     if(event.type==='delta'){partial+=event.text;if(state.queued)update({queued:false});}
     if(event.type==='expression')expression=event.expression;
     if(partial)schedulePaint();
    },pendingKey);
    if(abort.signal.aborted)return;
    if(!reply.trim())throw Error('暂时没有收到回复，请重试。');
    cancelPaint();
    pending=null;pendingKey=undefined;update({messages:[...next,{role:'assistant',content:reply,id:crypto.randomUUID(),...(sources?{sources}:{}),...(webSources?{webSources}:{}),...(expression?{expression}:{})}]});
   }catch(cause){
    cancelPaint();
    if(!abort.signal.aborted){
     const failed=partial?[...next,{role:'assistant' as const,content:partial,...(expression?{expression}:{}),incomplete:true}]:markIncomplete();
     update({messages:failed,errorCode:cause&&typeof cause==='object'&&'code' in cause?String(cause.code):undefined,error:cause instanceof Error&&/[一-鿿]/.test(cause.message)?cause.message:'连接暂时中断，请重试。'});
    }
   }
   finally{if(controller===abort){controller=null;update({busy:false,queued:false});}}
  },
 };
}
