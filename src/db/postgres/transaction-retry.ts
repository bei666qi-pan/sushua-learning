import {setTimeout as sleep} from 'node:timers/promises';

/** The callback must contain one complete database transaction, with no network
 * calls or other external effects. A failed transaction has already rolled back. */
export async function retryPostgresTransaction<T>(transaction:()=>Promise<T>):Promise<T>{
 for(let attempt=0;;attempt++)try{return await transaction();}catch(error){
  const code=(error as {code?:unknown})?.code;
  if(attempt>=2||code!=='40P01'&&code!=='40001')throw error;
  await sleep(20*2**attempt+Math.floor(Math.random()*20));
 }
}
