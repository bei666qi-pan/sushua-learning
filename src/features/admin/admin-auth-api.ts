import type {createAdminLogin} from './admin-login';
const COOKIE='__Host-sushua-admin';
type Login=ReturnType<typeof createAdminLogin>['login'];
export function createAdminAuthApi(input:{origin:string;login:Login;revoke(token:unknown):Promise<void>}){
  const origin=new URL(input.origin);
  if(origin.protocol!=='https:'||origin.origin!==input.origin)throw new Error('admin_origin_unavailable');
  function guard(request:Request){
    if(request.method!=='POST')return response(405,'method_not_allowed');
    // Next standalone constructs request.url from its internal bind address.
    // Accept the proxy's public authority only when every forwarded field matches.
    const proxyMatches=request.headers.get('host')===origin.host&&request.headers.get('x-forwarded-host')===origin.host&&request.headers.get('x-forwarded-proto')==='https';
    if((new URL(request.url).origin!==origin.origin&&!proxyMatches)||request.headers.get('origin')!==origin.origin
      ||['cross-site','same-site'].includes(request.headers.get('sec-fetch-site')??''))return response(403,'forbidden');
  }
  return {
    async login(request:Request){
      const denied=guard(request);if(denied)return denied;
      if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/json')return response(415,'unsupported_media_type');
      let body:unknown;
      try{body=await json(request);}catch(error){
        if(error instanceof Error&&error.message==='body_timeout')return response(408,'request_timeout');
        return response(error instanceof Error&&error.message==='too_large'?413:400,'invalid_request');
      }
      if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).join(',')!=='password'
        ||typeof (body as {password:unknown}).password!=='string')return response(400,'invalid_request');
      try{
        const result=await input.login((body as {password:string}).password);
        if(result.status!=='authenticated')return response(result.status==='limited'?429:result.status==='invalid'?401:503,result.status);
        if(!/^[a-f0-9]{64}$/.test(result.token)||!Number.isFinite(Date.parse(result.expiresAt)))return response(503,'unavailable');
        const reply=response(200,'authenticated');
        reply.headers.set('set-cookie',`${COOKIE}=${result.token}; Path=/; HttpOnly; Secure; SameSite=Strict; Expires=${new Date(result.expiresAt).toUTCString()}`);
        return reply;
      }catch{return response(503,'unavailable');}
    },
    async logout(request:Request){
      const denied=guard(request);if(denied)return denied;
      const cookies=(request.headers.get('cookie')??'').split(';').map(x=>x.trim()).filter(x=>x.split('=')[0]===COOKIE);
      if(cookies.length>1)return response(400,'invalid_request');
      const token=cookies[0]?.slice(COOKIE.length+1);
      if(token&&!/^[a-f0-9]{64}$/.test(token))return response(400,'invalid_request');
      try{if(token)await input.revoke(token);}catch{return response(503,'unavailable');}
      const reply=response(200,'signed_out');
      reply.headers.set('set-cookie',`${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
      return reply;
    },
  };
}
function response(status:number,code:string){return Response.json({status:code},{status,headers:{'cache-control':'no-store','pragma':'no-cache'}});}
async function json(request:Request){
  const reader=request.body?.getReader();if(!reader)throw new Error('missing_body');
  const chunks:Uint8Array[]=[];let size=0;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('body_timeout')),5000);});
  try{
    while(true){const part=await Promise.race([reader.read(),deadline]);if(part.done)break;size+=part.value.byteLength;
      if(size>4096)throw new Error('too_large');chunks.push(part.value);}
  }catch(error){
    void reader.cancel().catch(()=>undefined);
    throw error;
  }finally{if(timer)clearTimeout(timer);reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) as unknown;
}
