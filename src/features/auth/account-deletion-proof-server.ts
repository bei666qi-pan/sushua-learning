import {capacityPrefix,capacityRedis} from '@/features/capacity/server';
import {createAccountDeletionProof} from './account-deletion-proof';

function guardedNonce(purpose:'proof'|'apple-challenge'){
 const key=(hash:string)=>`${capacityPrefix()}:account-deletion-${purpose}:${hash}`;
 return createAccountDeletionProof({
  async issue(hash,binding){
   const result=await (await capacityRedis()).set(key(hash),binding,{EX:300,NX:true});
   if(result!=='OK')throw Error('account_deletion_proof_unavailable');
  },
  async consume(hash,binding){
   const result=await (await capacityRedis()).eval("if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end",{keys:[key(hash)],arguments:[binding]});
   return result===1;
  },
 });
}
export function accountDeletionProofServer(){return guardedNonce('proof');}
export function accountDeletionAppleChallengeServer(){return guardedNonce('apple-challenge');}
