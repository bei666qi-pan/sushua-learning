import {createHash,randomBytes} from 'node:crypto';

export type AdminSessionRecord={credentialVersion:string;expiresAt:string};
export type AdminSessionStore={
  create(tokenHash:string,record:AdminSessionRecord):Promise<void>;
  read(tokenHash:string):Promise<AdminSessionRecord|null>;
  revoke(tokenHash:string):Promise<void>;
};

/** Server-only. Issue only after rate-limited password verification. Supply a
 * shared durable store; no browser-supplied credential version is accepted. */
export function createAdminSessions(input:{store:AdminSessionStore;credentialVersion:string;now?:()=>Date}){
  const {store,credentialVersion}=input,now=input.now??(()=>new Date());
  if(typeof credentialVersion!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(credentialVersion))
    throw new Error('admin_session_unavailable');
  return {
    async issue(){
      try{
        const token=randomBytes(32).toString('hex');
        const expiresAt=new Date(now().getTime()+8*60*60*1000).toISOString();
        await store.create(hash(token),{credentialVersion,expiresAt});
        return {token,expiresAt};
      }catch{throw new Error('admin_session_unavailable');}
    },
    async verify(token:unknown){
      if(!validToken(token))return false;
      try{
        const row=await store.read(hash(token));
        if(!row||row.credentialVersion!==credentialVersion)return false;
        const expiry=Date.parse(row.expiresAt),at=now().getTime();
        return Number.isFinite(expiry)&&Number.isFinite(at)&&expiry>at;
      }catch{throw new Error('admin_session_unavailable');}
    },
    async revoke(token:unknown){
      if(!validToken(token))return;
      try{await store.revoke(hash(token));}
      catch{throw new Error('admin_session_unavailable');}
    },
  };
}
function validToken(value:unknown):value is string{return typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);}
function hash(token:string){return createHash('sha256').update('sushua.admin-session.v1\n').update(token).digest('hex');}
export {hash as hashAdminSessionToken};
