/** Handler factory only: no route or database access is enabled by importing it.
 * read must be the aggregate-validating reader, never a raw database result. */
export function createAdminRetentionHandler(input:{verify(token:unknown):Promise<boolean>;read(range:{from:string;to:string}):Promise<unknown>}){
  return async(request:Request)=>{
    if(request.method!=='GET')return reply(405,'method_not_allowed');
    if(['cross-site','same-site'].includes(request.headers.get('sec-fetch-site')??''))return reply(403,'forbidden');
    const url=new URL(request.url),origin=request.headers.get('origin');
    if(origin&&origin!==url.origin)return reply(403,'forbidden');
    const matches=(request.headers.get('cookie')??'').split(';').map(s=>s.trim()).filter(s=>s.startsWith('__Host-sushua-admin='));
    if(matches.length!==1)return reply(401,'unauthorized');
    const token=matches[0].slice('__Host-sushua-admin='.length);
    if(!/^[a-f0-9]{64}$/.test(token))return reply(401,'unauthorized');
    try{if(!await input.verify(token))return reply(401,'unauthorized');}
    catch{return reply(503,'unavailable');}
    const query=url.searchParams;
    if(query.getAll('from').length!==1||query.getAll('to').length!==1
      ||[...query.keys()].some(key=>key!=='from'&&key!=='to'))return reply(400,'invalid_request');
    try{
      const result=await input.read({from:query.get('from')!,to:query.get('to')!});
      return Response.json({data:result},{headers:{'cache-control':'no-store','pragma':'no-cache'}});
    }catch(error){
      return error instanceof Error&&error.message.startsWith('invalid_retention_')?reply(400,'invalid_request'):reply(503,'unavailable');
    }
  };
}
function reply(status:number,code:string){return Response.json({status:code},{status,headers:{'cache-control':'no-store','pragma':'no-cache'}});}
