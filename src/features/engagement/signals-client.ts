import type {AiSignalInput} from './signals';
export async function submitAiSignal(body:AiSignalInput,signal?:AbortSignal):Promise<{id?:string;kind?:string;status?:string;already?:boolean}>{
 const payload=body.kind==='pulse'&&body.note?.trim()?{id:body.id,kind:'pulse',value:body.value,note:body.note.trim()}
  :body.kind==='pulse'?{id:body.id,kind:'pulse',value:body.value}
  :{id:body.id,kind:'rating',surface:body.surface,targetKey:body.targetKey,value:body.value};
 const response=await fetch('/api/v1/ai-signals',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:signal??AbortSignal.timeout(8000)});
 const json=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(typeof json.error?.code==='string'?json.error.code:'unavailable');
 return json.data??{};
}
