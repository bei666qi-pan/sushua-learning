import {scrypt,timingSafeEqual} from 'node:crypto';

/** Admin-only credential verifier, separate from learner email OTP.
 * scrypt-v1 fixes N=2^17,r=8,p=1; configuration cannot lower the work factor.
 * The login boundary must rate-limit BEFORE calling this memory-hard operation.
 */
export function createAdminPasswordVerifier(encoded:string){
  const match=typeof encoded==='string'?/^scrypt-v1:([a-f0-9]{64}):([a-f0-9]{128})$/.exec(encoded):null;
  if(!match)throw new Error('admin_credentials_unavailable');
  const salt=Buffer.from(match[1],'hex'),expected=Buffer.from(match[2],'hex');
  return {async verify(password:unknown):Promise<boolean>{
    if(typeof password!=='string'||password.length===0||Buffer.byteLength(password,'utf8')>1024)return false;
    let actual:Buffer|undefined;
    try{
      actual=await new Promise<Buffer>((resolve,reject)=>scrypt(password,salt,64,
        {N:131072,r:8,p:1,maxmem:192*1024*1024},(error,result)=>error?reject(error):resolve(result)));
      return timingSafeEqual(actual,expected);
    }catch{throw new Error('admin_credentials_unavailable');}
    finally{actual?.fill(0);}
  }};
}
