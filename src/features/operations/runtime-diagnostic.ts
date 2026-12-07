import {activityPath} from '@/features/engagement/activity';

const names=['Error','TypeError','ReferenceError','SyntaxError','RangeError','URIError','EvalError','AbortError','NetworkError','NotAllowedError','NotSupportedError','SecurityError','QuotaExceededError','InvalidStateError','other'] as const;
const browsers=['wechat','quark','qq','edge','firefox','chrome','safari','other'] as const;
const platforms=['ios','android','desktop','other'] as const;
export type RuntimeDiagnostic={
 event:'error'|'unhandledrejection';name:typeof names[number];source:'app'|'external'|'unknown';
 browser:typeof browsers[number];platform:typeof platforms[number];page?:string;
 script?:string;line?:number;column?:number;
};

// An explicit interval prevents a forgotten setting from enabling collection later.
export function runtimeDiagnosticDeadline(value:string|undefined,now=Date.now()):number|undefined{
 if(!value)return;
 const parts=value.split('/');
 if(parts.length!==2||!parts.every(part=>/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(part)))return;
 const [start,end]=parts.map(part=>Date.parse(part));
 if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end-start>86400000||now<start||now>=end)return;
 return end;
}

function scriptLocation(raw:string,origin:string,line?:number,column?:number){
 try{
  const url=new URL(raw,origin);
  if(url.origin!==origin)return {source:'external' as const};
  const match=url.pathname.match(/^\/_next\/static\/chunks\/(?:[a-zA-Z0-9._-]+\/)*[a-zA-Z0-9._-]+-([a-fA-F0-9]{8,64})\.js$/);
  if(!match)return {source:'app' as const};
  return {source:'app' as const,script:match[1],...(validCoordinate(line)?{line}:{}),...(validCoordinate(column)?{column}:{})};
 }catch{return {source:'unknown' as const};}
}
function validCoordinate(value:unknown):value is number{return Number.isSafeInteger(value)&&Number(value)>=0&&Number(value)<=10000000;}
function browserInfo(agent:string){
 const browser=/MicroMessenger/i.test(agent)?'wechat':/Quark/i.test(agent)?'quark':/QQBrowser/i.test(agent)?'qq':/Edg(?:e|A|iOS)?\//i.test(agent)?'edge':/Firefox|FxiOS/i.test(agent)?'firefox':/Chrome|CriOS/i.test(agent)?'chrome':/Safari/i.test(agent)?'safari':'other';
 const platform=/iPhone|iPad|iPod/i.test(agent)?'ios':/Android/i.test(agent)?'android':/Windows|Macintosh|Linux/i.test(agent)?'desktop':'other';
 return {browser,platform} as Pick<RuntimeDiagnostic,'browser'|'platform'>;
}
type ErrorInput={type:string;filename?:string;lineno?:number;colno?:number;error?:unknown;reason?:unknown};
export function captureRuntimeDiagnostic(event:ErrorInput,origin:string,userAgent:string,pathname:string):RuntimeDiagnostic{
 const type=event.type==='unhandledrejection'?'unhandledrejection':'error';
 let name:RuntimeDiagnostic['name']='other';let stack='';
 try{
  const reason=(type==='error'?event.error:event.reason) as {name?:unknown;stack?:unknown}|null;
  if(reason&&typeof reason.name==='string'&&names.includes(reason.name as RuntimeDiagnostic['name']))name=reason.name as RuntimeDiagnostic['name'];
  if(reason&&typeof reason.stack==='string')stack=reason.stack.slice(0,16000);
 }catch{/* A hostile error object must not break the page. */}
 let location=event.filename?scriptLocation(event.filename,origin,event.lineno,event.colno):{source:'unknown' as const};
 if(location.source==='unknown'&&stack){
  for(const frame of stack.split('\n')){
   const match=frame.match(/(https?:\/\/[^\s()]+?\.js):(\d+):(\d+)/);
   if(!match)continue;
   const candidate=scriptLocation(match[1],origin,Number(match[2]),Number(match[3]));
   if(candidate.source==='app'&&'script' in candidate){location=candidate;break;}
   if(candidate.source==='external')location=candidate;
  }
 }
 const page=activityPath(pathname);
 return {event:type,name,...location,...browserInfo(userAgent),...(page?{page}:{})};
}

export function parseRuntimeDiagnostic(value:unknown):RuntimeDiagnostic{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_diagnostic');
 const v=value as Record<string,unknown>,allowed=['event','name','source','browser','platform','page','script','line','column'];
 if(Object.keys(v).some(key=>!allowed.includes(key))||!['error','unhandledrejection'].includes(String(v.event))||!names.includes(v.name as RuntimeDiagnostic['name'])||!['app','external','unknown'].includes(String(v.source))||!browsers.includes(v.browser as RuntimeDiagnostic['browser'])||!platforms.includes(v.platform as RuntimeDiagnostic['platform']))throw Error('invalid_diagnostic');
 if(v.page!==undefined&&(typeof v.page!=='string'||activityPath(v.page)!==v.page))throw Error('invalid_diagnostic');
 if(v.script!==undefined&&(v.source!=='app'||typeof v.script!=='string'||!/^[a-fA-F0-9]{8,64}$/.test(v.script)))throw Error('invalid_diagnostic');
 if((v.line!==undefined||v.column!==undefined)&&(!v.script||(v.line!==undefined&&!validCoordinate(v.line))||(v.column!==undefined&&!validCoordinate(v.column))))throw Error('invalid_diagnostic');
 return {event:v.event as RuntimeDiagnostic['event'],name:v.name as RuntimeDiagnostic['name'],source:v.source as RuntimeDiagnostic['source'],browser:v.browser as RuntimeDiagnostic['browser'],platform:v.platform as RuntimeDiagnostic['platform'],...(v.page!==undefined?{page:v.page as string}:{}),...(v.script!==undefined?{script:v.script as string}:{}),...(v.line!==undefined?{line:v.line as number}:{}),...(v.column!==undefined?{column:v.column as number}:{})};
}
