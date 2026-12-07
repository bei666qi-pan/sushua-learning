import {parseModelRoutingConfig} from '../ai/model-routing-config';

/** Read boundary only. The store must report credential presence, not secrets.
 * Reconstruct the response rather than serializing a store/config object. */
export function createAdminAiConfigReader(input:{verify(token:unknown):Promise<boolean>;read():Promise<unknown>}){
  return async(request:Request)=>{
    if(request.method!=='GET')return reply(405,'method_not_allowed');
    const url=new URL(request.url),origin=request.headers.get('origin');
    if(['cross-site','same-site'].includes(request.headers.get('sec-fetch-site')??'')
      ||(origin&&origin!==url.origin))return reply(403,'forbidden');
    const cookies=(request.headers.get('cookie')??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith('__Host-sushua-admin='));
    if(cookies.length!==1)return reply(401,'unauthorized');
    const token=cookies[0].slice('__Host-sushua-admin='.length);
    if(!/^[a-f0-9]{64}$/.test(token))return reply(401,'unauthorized');
    try{
      if(!await input.verify(token))return reply(401,'unauthorized');
      if(url.search)return reply(400,'invalid_request');
      const value=await input.read();
      if(!record(value)||!Number.isSafeInteger(value.version)||Number(value.version)<1||!record(value.credentials))throw new Error();
      const routing=parseModelRoutingConfig(value.routing);
      const {minimax,volcano,mimo}=value.credentials;
      if(typeof minimax!=='boolean'||typeof volcano!=='boolean')throw new Error();
      return Response.json({data:{version:value.version,routing,credentials:{minimax,volcano,...(typeof mimo==='boolean'?{mimo}:{})}}},{headers:{'cache-control':'no-store','pragma':'no-cache'}});
    }catch{return reply(503,'unavailable');}
  };
}
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value);}
function reply(status:number,statusCode:string){return Response.json({status:statusCode},{status,headers:{'cache-control':'no-store','pragma':'no-cache'}});}
