import type {ProviderFailureCode} from './model-fallback';

function machineCode(body:unknown,provider?:string){
 const value=body&&typeof body==='object'?body as {error?:{code?:unknown;type?:unknown;message?:unknown};detail?:unknown;message?:unknown;code?:unknown;base_resp?:{status_code?:unknown}}:{};
 const code=value.error?.code??value.error?.type??value.code??value.base_resp?.status_code;
 if(code!==undefined)return code;
 if(provider==='minimax'&&(value.detail??value.error?.message??value.message)==='insufficient balance (1008)')return 1008;
}

/** Only documented pre-generation refusals authorize releasing a model hold. */
export function providerAdmissionRejection(body:unknown,provider?:string):'budget_exceeded'|'authentication'|'rate_limited'|undefined{
 if(!body||typeof body!=='object'||'usage' in body||'choices' in body)return;
 const code=machineCode(body,provider);
 if(typeof code!=='string'&&typeof code!=='number')return;
 if(['insufficient_quota','quota_exceeded','insufficient_balance','balance_not_enough'].includes(String(code)))return 'budget_exceeded';
 if(provider!=='minimax')return;
 if(typeof code!=='number'&&(typeof code!=='string'||!/^\d{4}$/.test(code)))return;
 if([1008,2056].includes(Number(code)))return 'budget_exceeded';
 if([1004,2049].includes(Number(code)))return 'authentication';
 if([1002,1041,2045].includes(Number(code)))return 'rate_limited';
}

/** Classify only known machine codes, never display vendor response text. */
export function providerHttpFailure(status:number,body:unknown,provider?:string):ProviderFailureCode{
 const value=body&&typeof body==='object'?body as {error?:{code?:unknown;type?:unknown;message?:unknown};detail?:unknown;message?:unknown;code?:unknown;base_resp?:{status_code?:unknown}}:{};
 const code=machineCode(body,provider);
 // https://platform.minimaxi.com/docs/api-reference/errorcode
 if(provider==='minimax'){const detail=value.detail??value.error?.message??value.message;if(detail==='input new_sensitive (1026)')return 'safety_refusal';const numeric=Number(code);if([1008,2056].includes(numeric))return 'budget_exceeded';if([1002,1041,2045].includes(numeric))return 'rate_limited';if(numeric===1001)return 'timeout';if([1004,2049].includes(numeric))return 'authentication';if([1026,1027].includes(numeric))return 'safety_refusal';}
 if(status===402||['insufficient_quota','quota_exceeded','insufficient_balance','balance_not_enough'].includes(String(code)))return 'budget_exceeded';
 return status===429?'rate_limited':status>=500?'unavailable':status===401||status===403?'authentication':'invalid_output';
}
export async function readProviderHttpFailure(response:Response,provider?:string,onBody?:(body:unknown)=>void):Promise<ProviderFailureCode>{
 if(response.status===529){void response.body?.cancel().catch(()=>{});return 'unavailable';}
 const reader=response.body?.getReader();if(!reader)return providerHttpFailure(response.status,null,provider);
 let text='',bytes=0;const decoder=new TextDecoder();
 try{while(true){const {value,done}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>16384)return providerHttpFailure(response.status,null,provider);text+=decoder.decode(value,{stream:true});}text+=decoder.decode();let body:unknown;try{body=JSON.parse(text);}catch{}onBody?.(body);return providerHttpFailure(response.status,body,provider);}
 catch{return providerHttpFailure(response.status,null,provider);}finally{await reader.cancel().catch(()=>{});}
}
