import {createRemoteJWKSet,jwtVerify,type JWTVerifyGetKey} from 'jose';

type ExchangeResult = {status:'verified';refreshToken:string}|{status:'rejected'|'unknown'};
const appleKeys=createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'));

/** The expected subject must come from an already verified Apple identity, never the client. */
export async function exchangeAppleAuthorizationCode(input:{
 clientId:string;clientSecret:string;code:string;expectedSubject:string;
 fetch?:typeof fetch;verifyKey?:JWTVerifyGetKey;
}):Promise<ExchangeResult>{
 if(!input.clientId||!input.clientSecret||!input.code||input.code.length>4096||!input.expectedSubject)return {status:'rejected'};
 try{
  const body=new URLSearchParams({client_id:input.clientId,client_secret:input.clientSecret,code:input.code,grant_type:'authorization_code'});
  const response=await (input.fetch??fetch)('https://appleid.apple.com/auth/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body,redirect:'error',signal:AbortSignal.timeout(10000)});
  if(response.status===400)return {status:'rejected'};
  if(response.status!==200||!response.body)return {status:'unknown'};
  const reader=response.body.getReader();const chunks:Uint8Array[]=[];let length=0;
  try{
   for(;;){const item=await reader.read();if(item.done)break;length+=item.value.length;if(length>32768)return {status:'unknown'};chunks.push(item.value);}
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const result:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!result||typeof result!=='object'||!('id_token' in result)||typeof result.id_token!=='string'||!('refresh_token' in result)||typeof result.refresh_token!=='string'||!result.refresh_token||result.refresh_token.length>4096)return {status:'unknown'};
  const {payload}=await jwtVerify(result.id_token,input.verifyKey??appleKeys,{issuer:'https://appleid.apple.com',audience:input.clientId,algorithms:['RS256'],requiredClaims:['iss','aud','sub','exp','iat'],maxTokenAge:'1h'});
  if(payload.sub!==input.expectedSubject)return {status:'rejected'};
  return {status:'verified',refreshToken:result.refresh_token};
 }catch{return {status:'unknown'};}
}
