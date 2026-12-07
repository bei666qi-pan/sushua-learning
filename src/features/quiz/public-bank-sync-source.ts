import {createHash} from 'node:crypto';
import type {Bank,Question} from '@/lib/types';

/** Bind responses to the actual public bank and question definitions, not only its slug. */
export function publicBankSourceRevision(bank:Pick<Bank,'id'|'slug'>,questions:Question[]):string{
 const items=[...questions].sort((a,b)=>a.id-b.id).map(q=>[q.id,q.type,q.stem,q.options,q.answer]);
 return createHash('sha256').update(JSON.stringify([bank.id,bank.slug,items])).digest('hex');
}
