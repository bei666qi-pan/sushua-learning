import type {TenantTransaction} from '@/db/postgres/runtime';
/** AI is available by default. Keep the existing caller seam and verify account access. */
export async function requireSiteOrTaskConsent(transaction:TenantTransaction,learnerId:string,_taskConsent?:boolean){
 await transaction.query('SELECT assert_learner_access_v1($1)',[learnerId]);
}
