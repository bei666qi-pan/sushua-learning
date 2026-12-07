import {timingSafeEqual} from 'node:crypto';
export function createAdminOperationsHandler(input:{kind:'operations'|'feedback';token?:string;read:(value:number)=>Promise<unknown>}){
 return async(request:Request)=>{
  const expected=Buffer.from(input.token??''),given=Buffer.from(request.headers.get('x-admin-token')??'');
  if(!expected.length||expected.length!==given.length||!timingSafeEqual(expected,given))return reply(401,'unauthorized');
  if(request.method!=='GET')return reply(405,'method_not_allowed');
  const query=new URL(request.url).searchParams,key=input.kind==='operations'?'days':'offset';
  if([...query.keys()].some(item=>item!==key)||query.getAll(key).length>1)return reply(400,'invalid_request');
  const raw=query.get(key)??(key==='days'?'7':'0'),value=Number(raw);
  if(!/^\d+$/.test(raw)||!Number.isSafeInteger(value)||(key==='days'?![1,7,30].includes(value):value<0||value>100000))return reply(400,'invalid_request');
  try{return Response.json({data:await input.read(value)},{headers:{'cache-control':'no-store'}});}catch{return reply(503,'unavailable');}
 };
}
function reply(status:number,code:string){return Response.json({error:code},{status,headers:{'cache-control':'no-store'}});}
