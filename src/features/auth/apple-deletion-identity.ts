import {createHash} from 'node:crypto';
import {createRemoteJWKSet,jwtVerify,type JWTVerifyGetKey} from 'jose';
const appleKeys=createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'));

/** Verify Apple's signature, app audience and the one-time native challenge. */
export async function verifyAppleDeletionIdentity(input:{token:string;clientId:string;nonce:string;verifyKey?:JWTVerifyGetKey}):Promise<string|undefined>{
 try{
  const {payload}=await jwtVerify(input.token,input.verifyKey??appleKeys,{issuer:'https://appleid.apple.com',audience:input.clientId,algorithms:['RS256'],requiredClaims:['iss','aud','sub','exp','iat'],maxTokenAge:'1h'});
  const hashed=createHash('sha256').update(input.nonce).digest('hex');
  if(typeof payload.sub!=='string'||!payload.sub||typeof payload.nonce!=='string'||(payload.nonce!==input.nonce&&payload.nonce!==hashed))return undefined;
  return payload.sub;
 }catch{return undefined;}
}
