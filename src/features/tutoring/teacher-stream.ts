import type {WebCitation} from '@/features/ai/response-wire';
import {parseTeacherSources,type TeacherSource} from './teacher-sources';
export type TeacherExpression='thinking'|'encourage'|'celebrate';
export type TeacherEvent={type:'queue';waiting:boolean}|{type:'delta';text:string}|{type:'expression';expression:TeacherExpression}|{type:'web-sources';sources:WebCitation[]}|{type:'sources';sources:TeacherSource[]}|{type:'done';receipt?:{provider:string;model:string;usage:unknown;requestId?:string}}|{type:'error';message:string;code?:string};
export async function* readSse(body:ReadableStream<Uint8Array>,signal?:AbortSignal):AsyncGenerator<string>{
 const reader=body.getReader(),decoder=new TextDecoder();let buffer='';
 const abort=()=>{void reader.cancel().catch(()=>{});};signal?.addEventListener('abort',abort,{once:true});
 try{while(true){signal?.throwIfAborted();const {done,value}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});
  let match:RegExpExecArray|null;while((match=/\r?\n\r?\n/.exec(buffer))){const frame=buffer.slice(0,match.index);buffer=buffer.slice(match.index+match[0].length);const data=frame.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');if(data)yield data;}
  if(buffer.length>65536)throw Error('流式响应无效');
 }signal?.throwIfAborted();}finally{signal?.removeEventListener('abort',abort);await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export async function readTeacherStream(response:Response,onEvent:(event:TeacherEvent)=>void,signal?:AbortSignal){
 if(!response.ok){const data=await response.json();throw Object.assign(Error(data.error?.message??'暂时无法回复，请重试。'),{code:data.error?.code});}
 if(!response.body)throw Error('没有收到回复，请重试。');let reply='',done=false;
 for await(const data of readSse(response.body,signal)){const event=JSON.parse(data) as TeacherEvent;
  if(event.type==='error')throw Object.assign(Error(event.message),{code:event.code});
  if(event.type==='delta'){if(typeof event.text!=='string'||reply.length+event.text.length>48000)throw Error('回复内容异常，请重试。');reply+=event.text;onEvent(event);}
  else if(event.type==='web-sources'){if(!Array.isArray(event.sources)||event.sources.length>16)throw Error('回复来源异常');const sources=event.sources.filter(s=>s&&typeof s.url==='string'&&/^https?:\/\//.test(s.url)&&typeof s.title==='string').slice(0,16);onEvent({type:'web-sources',sources});}
  else if(event.type==='sources')onEvent({type:'sources',sources:parseTeacherSources(event.sources)});
  else if(event.type==='expression'&&['thinking','encourage','celebrate'].includes(event.expression))onEvent(event);
  else if(event.type==='queue'&&typeof event.waiting==='boolean')onEvent(event);
  else if(event.type==='done'){done=true;break;}
 }
 if(!done||!reply.trim())throw Error('回复中断了，请重新发送。');return reply;
}
