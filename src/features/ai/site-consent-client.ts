import {localizedFetch as fetch} from '@/i18n/browser';
import {learningFetch} from '@/features/auth/learning-session';
type Status={learnerId:string;granted:boolean};
/** Shared by feature actions. Server state, not localStorage, is authoritative. */
export function createSiteConsentClient(input:{fetcher?:typeof fetch;confirm?:()=>Promise<boolean>}){
 const fetcher=input.fetcher??learningFetch;
 let pending:Promise<string>|undefined;
 async function request(init?:RequestInit):Promise<Status>{
  try{
   const response=await fetcher('/api/v1/ai-consent',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(15000),...init});
   if(!response.ok){const code=(await response.json().catch(()=>null))?.error?.code;throw new Error(['authentication_required','account_banned'].includes(code)?code:'site_consent_unavailable');}
   const body=await response.json();const data=body?.data;
   if(!data||typeof data.granted!=='boolean'||typeof data.learnerId!=='string'
    ||!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.learnerId))throw new Error('site_consent_unavailable');
   return data;
  }catch(error){if(error instanceof Error&&['authentication_required','account_banned'].includes(error.message))throw error;throw new Error('site_consent_unavailable');}
 }
 async function ensure(){
  const state=await request();
  return state.learnerId;
 }
 return {read:(signal?:AbortSignal)=>request(signal?{signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])}:undefined),ensure(){
  pending??=ensure().finally(()=>{pending=undefined;});
  return pending;
 }};
}
