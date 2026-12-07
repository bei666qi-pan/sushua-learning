import type {Queue} from 'bullmq';
/** Only Redis execution history is removed; durable business rows remain. */
export async function cleanQueueHistory(queue:Pick<Queue,'clean'>){
 await queue.clean(24*60*60*1000,200,'completed');
 await queue.clean(7*24*60*60*1000,200,'failed');
}
