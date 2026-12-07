import {measureLatency} from '../observability/latency-trace';
import {recordProviderRateLimit} from './provider-metrics';
import {acquireProviderPermit} from './provider-lease';
import {capacityControl,CapacityError} from './server';
import {readRetryAfterMs} from './retry';
import {capacityAdmitted} from './wait';
/** The permit was refused before the network request began. */
export class ProviderCapacityNotSent extends CapacityError{
 constructor(error:CapacityError){super(error.code,error.retryAfter);this.name='ProviderCapacityNotSent';}
}
/** Hold the distributed permit for the entire body, including streaming replies. */
export function capacityFetch(provider:string,fetcher:typeof fetch=fetch,options:{waitMs?:number;acquire?:typeof acquireProviderPermit;onDispatch?:()=>void}={}):typeof fetch{
 return async(url,init)=>{
  let permit:Awaited<ReturnType<typeof acquireProviderPermit>>;
  try{permit=await measureLatency('capacity.provider_acquire',()=>(options.acquire??acquireProviderPermit)(provider,init?.signal,300000,options.waitMs));}
  catch(error){if(error instanceof CapacityError)throw new ProviderCapacityNotSent(error);throw error;}
  const {signal,release}=permit;
  try{
   try{signal.throwIfAborted();await capacityAdmitted();signal.throwIfAborted();}catch(error){if(error instanceof CapacityError)throw new ProviderCapacityNotSent(error);throw error;}
   options.onDispatch?.();
   const response=await measureLatency('model.network_headers',()=>fetcher(url,{...init,signal}));
   if(response.status===429){
    await recordProviderRateLimit(provider);
    // Share upstream backpressure across web/worker processes without hiding its response.
    try{await (await capacityControl()).cooldown('provider:'+provider,readRetryAfterMs(response.headers.get('retry-after')));}catch{/* Preserve the upstream rejection. */}
   }
   if(!response.body){await release();return response;}
   const reader=response.body.getReader();
   return new Response(new ReadableStream<Uint8Array>({
    async pull(controller){try{const part=await reader.read();if(part.done){await release();controller.close();}else controller.enqueue(part.value);}catch(error){await release();controller.error(error);}},
    async cancel(reason){try{await reader.cancel(reason);}finally{await release();}},
   }),{status:response.status,statusText:response.statusText,headers:response.headers});
  }catch(error){await release();throw error;}
 };
}
