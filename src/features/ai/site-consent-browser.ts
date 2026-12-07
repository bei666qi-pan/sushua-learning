'use client';
import {createSiteConsentClient} from './site-consent-client';
const client=createSiteConsentClient({});
export async function ensureSiteAiConsent(){
 try{return await client.ensure();}
 catch(error){
  const code=error instanceof Error?error.message:'';
  throw Object.assign(new Error(code==='authentication_required'?'登录已失效，请重新登录。':code==='account_banned'?'此账号已停用，请联系管理员。':'暂时无法确认学习身份，请稍后重试。'),{code});
 }
}

export const readSiteAiStatus=(signal?:AbortSignal)=>client.read(signal);
