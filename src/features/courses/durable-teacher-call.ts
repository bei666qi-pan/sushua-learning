import type {PostgresRuntime,TenantContext} from '@/db/postgres/runtime';
import type {createMiniMaxTeacher} from '@/features/tutoring/teacher-minimax';
type Response=Awaited<ReturnType<NonNullable<ReturnType<typeof createMiniMaxTeacher>>['answer']>>;
/** Save the raw reply and receipt before parsing; never replay an unknown sent call. */
export async function durableTeacherCall(runtime:PostgresRuntime,actor:TenantContext,table:'course_jobs'|'course_work_items',id:string,lease:string,key:string,invoke:()=>Promise<Response>):Promise<Response>{
 const column=table==='course_jobs'?'note_checkpoint':'checkpoint';
 const saved=await runtime.withTenant(actor,async tx=>{
  const row=(await tx.query<{data:Record<string,unknown>}>(`SELECT ${column} AS data FROM ${table} WHERE id=$1 AND lease_token=$2 AND state='running' FOR UPDATE`,[id,lease])).rows[0];if(!row)throw Error('job_cancelled');
  const prior=row.data?.[key] as {state:string;response?:Response}|undefined;
  if(prior?.response)return prior.response;
  if(prior?.state==='sent')throw Error('teacher_generation_uncertain');
  await tx.query(`UPDATE ${table} SET ${column}=coalesce(${column},'{}'::jsonb)||jsonb_build_object($3::text,'{"state":"sent"}'::jsonb) WHERE id=$1 AND lease_token=$2`,[id,lease,key]);
 });
 if(saved)return saved;
 const response=await invoke();
 await runtime.withTenant(actor,async tx=>{const saved=await tx.query(`UPDATE ${table} SET ${column}=coalesce(${column},'{}'::jsonb)||jsonb_build_object($3::text,$4::jsonb) WHERE id=$1 AND lease_token=$2 AND state='running' RETURNING id`,[id,lease,key,JSON.stringify({state:'received',response})]);if(!saved.rows.length)throw Error('job_cancelled');});
 return response;
}
