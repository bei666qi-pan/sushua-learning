import {v7 as uuidv7} from 'uuid';

export type AdminLoginGate={acquire(id:string):Promise<boolean>;valid(id:string):Promise<boolean>;release(id:string):Promise<void>};
type LoginResult={status:'limited'|'invalid'|'unavailable'}|{status:'authenticated';token:string;expiresAt:string};

/** Keep one instance per process. Local busy state remains held until the real
 * verifier settles; a timeout must not start overlapping scrypt work. */
export function createAdminLogin(input:{gate:AdminLoginGate;verifier:{verify(password:unknown):Promise<boolean>};
  sessions:{issue(lease:string):Promise<{token:string;expiresAt:string}>}}){
  let busy=false;
  return {async login(password:unknown):Promise<LoginResult>{
    if(busy)return {status:'limited'};
    if(typeof password!=='string'||!password.length||Buffer.byteLength(password,'utf8')>1024)return {status:'invalid'};
    busy=true;
    const lease=uuidv7(),started=performance.now();
    let acquired=false;
    let result:LoginResult={status:'unavailable'};
    try{
      acquired=await input.gate.acquire(lease);
      if(!acquired)result={status:'limited'};
      else{
        const matched=await input.verifier.verify(password);
        if(performance.now()-started>=25_000||!await input.gate.valid(lease))result={status:'unavailable'};
        else if(!matched)result={status:'invalid'};
        else result={status:'authenticated',...await input.sessions.issue(lease)};
      }
    }catch{result={status:'unavailable'};}
    finally{
      if(acquired){try{await input.gate.release(lease);}catch{result={status:'unavailable'};}}
      busy=false;
    }
    return result;
  }};
}
