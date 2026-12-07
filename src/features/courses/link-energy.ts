import type {TenantTransaction} from '@/db/postgres/runtime';

/** Validate the complete selection against real frozen reservation rules, without charging. */
export async function checkLinkImportEnergy(tx:TenantTransaction,episodeIds:string[]){
 if(episodeIds.length)await tx.query('SELECT check_course_link_energy_v1($1::uuid[])',[episodeIds]);
}
