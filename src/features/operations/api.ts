import {parseClientOperationalEvent,type OperationalEvent} from './events';
export function createOperationalEventHandler(input:{origin:string;allow:(request:Request)=>boolean|Promise<boolean>;identity:(request:Request)=>Promise<{learnerId:string;setCookie?:string}>;record:(event:OperationalEvent)=>unknown;runtimeDiagnosticsEnabled?:boolean}){
 return async(request:Request)=>{
  if(request.method!=='POST')return new Response(null,{status:405});
  if(request.headers.get('origin')!==input.origin||request.headers.get('sec-fetch-site')==='cross-site')return new Response(null,{status:403});
  if(!await input.allow(request))return new Response(null,{status:429});
  if(!request.headers.get('content-type')?.startsWith('application/json'))return new Response(null,{status:415});
  let event:ReturnType<typeof parseClientOperationalEvent>;
  try{if(Number(request.headers.get('content-length'))>1024)return new Response(null,{status:413});const reader=request.body?.getReader();if(!reader)return new Response(null,{status:400});let bytes=0;const parts:Uint8Array[]=[];
   try{while(true){const item=await reader.read();if(item.done)break;bytes+=item.value.byteLength;if(bytes>1024){await reader.cancel();return new Response(null,{status:413});}parts.push(item.value);}}finally{reader.releaseLock();}
   event=parseClientOperationalEvent(JSON.parse(Buffer.concat(parts).toString('utf8')));
  }catch{return new Response(null,{status:400});}
  try{const identity=await input.identity(request);const {diagnostic,...base}=event;await input.record({...base,...(input.runtimeDiagnosticsEnabled&&diagnostic?{diagnostic}:{}),origin:'client',learnerId:identity.learnerId});return new Response(null,{status:204,headers:identity.setCookie?{'set-cookie':identity.setCookie}:{}});}catch{return new Response(null,{status:503});}
 };
}
