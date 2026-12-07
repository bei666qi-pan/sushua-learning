import type {PostgresRuntime} from '@/db/postgres/runtime';
type Actor={learnerId:string;userId?:string};
/** Compatibility for older clients; availability is a product policy, not a fabricated consent grant. */
export function createSiteConsentModule(runtime:PostgresRuntime,_options:{now?:()=>Date}={}){
 async function read(actor:Actor){
  await runtime.withTenant(actor,tx=>tx.query('SELECT assert_learner_access_v1($1)',[actor.learnerId]));
  return {granted:true} as const;
 }
 return {read,grant:(actor:Actor,_accepted:boolean)=>read(actor),revoke:read};
}
