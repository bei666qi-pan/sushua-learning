import {createHash} from 'node:crypto';
import {getDb,isOwner} from '@/lib/db';
import type {Bank} from '@/lib/types';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import type {AnnotationIdentity} from './api';
/** Exchange an already valid owner capability for account-scoped reading only. */
export async function annotationBankAccess(bank:Bank,actor:AnnotationIdentity,ownerKey:string|null){
 const owner=isOwner(bank,ownerKey);
 if(actor.kind!=='user')return owner;
 const runtime=getPostgresServerRuntime();
 if(owner){
  const hash=createHash('sha256').update(ownerKey!).digest('hex');
  await runtime.withTenant(actor,tx=>tx.query('INSERT INTO annotation_bank_access(learner_id,bank_slug,owner_key_hash) VALUES($1,$2,$3) ON CONFLICT(learner_id,bank_slug) DO UPDATE SET owner_key_hash=excluded.owner_key_hash',[actor.learnerId,bank.slug,hash]));
  return true;
 }
 const current=getDb().prepare('SELECT owner_key_hash FROM banks WHERE id=?').get(bank.id) as {owner_key_hash:string}|undefined;
 if(!current)return false;
 const granted=await runtime.withTenant(actor,tx=>tx.query('SELECT 1 FROM annotation_bank_access WHERE learner_id=$1 AND bank_slug=$2 AND owner_key_hash=$3',[actor.learnerId,bank.slug,current.owner_key_hash]));
 return !!granted.rows.length;
}
