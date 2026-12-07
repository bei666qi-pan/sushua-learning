import {CapacityError} from '@/features/capacity/server';
export class VisualProviderError extends Error{constructor(message:string,readonly sent:boolean,readonly requestId?:string){super(message);}}
/** base64 avoids transient vendor URLs and any user-controlled server-side download. */
export async function generateMiniMaxImage(prompt:string,env:Readonly<Record<string,string|undefined>>,send:typeof fetch,signal?:AbortSignal){
 const key=env.MINIMAX_IMAGE_API_KEY?.trim()||env.MINIMAX_API_KEY?.trim();
 if(!key)throw new VisualProviderError('visual_not_configured',false);
 if(!prompt.trim()||prompt.length>1500)throw new VisualProviderError('visual_invalid',false);
 if(signal?.aborted)throw new VisualProviderError('visual_cancelled',false);
 let response:Response;
 try{response=await send(env.MINIMAX_IMAGE_URL??'https://api.minimax.cn/v1/image_generation',{method:'POST',redirect:'error',headers:{authorization:`Bearer ${key}`,'content-type':'application/json'},body:JSON.stringify({model:'image-01',prompt,n:1,aspect_ratio:'4:3',response_format:'base64',prompt_optimizer:false}),signal:AbortSignal.any([AbortSignal.timeout(120000),...(signal?[signal]:[])])});}
 catch(error){throw new VisualProviderError(error instanceof CapacityError?'visual_rate_limited':'visual_receipt_unknown',!(error instanceof CapacityError));}
 if(!response.ok){await response.body?.cancel();throw new VisualProviderError(response.status===429?'visual_rate_limited':'visual_provider_failed',response.status>=500);}
 const reader=response.body?.getReader();if(!reader)throw new VisualProviderError('visual_receipt_unknown',true);
 const chunks:Uint8Array[]=[];let size=0;
 try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>15_000_000)throw Error();chunks.push(part.value);}}
 catch{throw new VisualProviderError('visual_receipt_unknown',true);}finally{await reader.cancel().catch(()=>{});}
 let body:Record<string,unknown>;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new VisualProviderError('visual_receipt_unknown',true);}
 const base=body.base_resp as {status_code?:number}|undefined,id=typeof body.id==='string'?body.id:undefined;
 if(base?.status_code)throw new VisualProviderError(base.status_code===1002?'visual_rate_limited':'visual_provider_failed',false,id);
 const encoded=(body.data as {image_base64?:unknown[]}|undefined)?.image_base64?.[0];
 if(typeof encoded!=='string'||!encoded.length||encoded.length>14_000_000||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))throw new VisualProviderError('visual_receipt_unknown',true,id);
 const sharp=(await import('sharp')).default;
 let bytes:Buffer;try{bytes=await sharp(Buffer.from(encoded,'base64'),{limitInputPixels:16_000_000}).png().toBuffer();}catch{throw new VisualProviderError('visual_invalid',true,id);}
 return {bytes,requestId:id,provider:'minimax',model:'image-01',images:1,currency:'CNY',cost:'0.025000',basis:'published_image_rate'};
}
