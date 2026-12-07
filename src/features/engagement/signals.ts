import type {CurrentIdentity} from '../auth/current-identity';
export const RATING_SURFACES=['teacher.chat','tutor.explain','tutor.hint'] as const;
export const RATING_VALUES=['up','down'] as const;
export const PULSE_VALUES=['offer','useful','ok','not','skipped'] as const;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const target=/^[a-zA-Z0-9._:-]{1,128}$/;
export type RatingInput={id:string;kind:'rating';surface:typeof RATING_SURFACES[number];targetKey:string;value:typeof RATING_VALUES[number]};
export type PulseInput={id:string;kind:'pulse';value:typeof PULSE_VALUES[number];note?:string};
export type AiSignalInput=RatingInput|PulseInput;
export function parseAiSignal(value:unknown):AiSignalInput{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('signal_invalid');
 const body=value as Record<string,unknown>;
 const keys=Object.keys(body).sort().join(',');
 if(typeof body.id!=='string'||!uuid.test(body.id))throw new Error('signal_invalid');
 if(body.kind==='rating'){
  if(keys!=='id,kind,surface,targetKey,value'
   ||typeof body.surface!=='string'||!RATING_SURFACES.some(item=>item===body.surface)
   ||typeof body.targetKey!=='string'||!target.test(body.targetKey)
   ||typeof body.value!=='string'||!RATING_VALUES.some(item=>item===body.value))throw new Error('signal_invalid');
  return {id:body.id,kind:'rating',surface:body.surface as RatingInput['surface'],targetKey:body.targetKey,value:body.value as RatingInput['value']};
 }
 if(body.kind!=='pulse'||typeof body.value!=='string'||!PULSE_VALUES.some(item=>item===body.value))throw new Error('signal_invalid');
 if(keys==='id,kind,value')return {id:body.id,kind:'pulse',value:body.value as PulseInput['value']};
 if(keys!=='id,kind,note,value'||typeof body.note!=='string'||body.note.length>120)throw new Error('signal_invalid');
 return {id:body.id,kind:'pulse',value:body.value as PulseInput['value'],note:body.note.trim()};
}
export function createSignalsHandler(input:{enabled:boolean;origin?:string;
 identity?:{resolve(request:Request):Promise<CurrentIdentity>};
 save?:(identity:CurrentIdentity,body:AiSignalInput)=>Promise<unknown>;
}){
 return async(request:Request)=>{
  if(!input.enabled)return reply(404,'not_found');
  if(request.method!=='POST')return reply(405,'method_not_allowed');
  let origin:string;try{origin=new URL(input.origin??'').origin;}catch{return reply(503,'unavailable');}
  if(request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site')return reply(403,'forbidden');
  if(!request.headers.get('content-type')?.startsWith('application/json'))return reply(415,'invalid_request');
  let body:AiSignalInput;
  try{
   const reader=request.body?.getReader();if(!reader)throw new Error();
   let length=0;const chunks:Uint8Array[]=[];
   try{while(true){const chunk=await reader.read();if(chunk.done)break;length+=chunk.value.byteLength;if(length>4000){await reader.cancel();throw new Error();}chunks.push(chunk.value);}}finally{reader.releaseLock();}
   body=parseAiSignal(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  }catch{return reply(400,'invalid_request');}
  if(!input.identity||!input.save)return reply(503,'unavailable');
  let identity:CurrentIdentity|undefined;
  try{
   identity=await input.identity.resolve(request);
   const result=await input.save(identity,body);
   return cookie(Response.json({data:result??{accepted:true}},{status:200,headers:{'cache-control':'private, no-store',vary:'Cookie'}}));
  }catch(error){
   const message=error instanceof Error?error.message:'';
   const code=['rating_rate_limited','rating_conflict','pulse_conflict'].find(item=>message.includes(item));
   return cookie(reply(code==='rating_rate_limited'?429:code?409:503,code??'unavailable'));
  }
  function cookie(response:Response){if(identity?.kind==='guest')response.headers.set('set-cookie',identity.setCookie);return response;}
 };
}
function reply(status:number,code:string){return Response.json({error:{code}},{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});}
