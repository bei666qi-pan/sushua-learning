import {createHash,randomBytes} from 'node:crypto';

type Identity = {userId:string; sessionId:string};
type Store = {issue(key:string, binding:string):Promise<void>; consume(key:string,binding:string):Promise<boolean>};
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const binding=(identity:Identity)=>digest(JSON.stringify([identity.userId,identity.sessionId,'account-deletion']));

/** A successful fresh verification yields a short-lived, session-bound, single-use proof. */
export function createAccountDeletionProof(store:Store) {
 return {
  async issue(identity:Identity){
   const proof=randomBytes(32).toString('base64url');
   await store.issue(digest(proof),binding(identity));
   return proof;
  },
  async consume(identity:Identity,proof:string){
   if(!/^[A-Za-z0-9_-]{43}$/.test(proof) || Buffer.from(proof,'base64url').toString('base64url')!==proof)return false;
   return store.consume(digest(proof),binding(identity));
  },
 };
}
