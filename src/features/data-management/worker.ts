import type {NoteVisualDefinition} from '@/features/courses/note-visual-contract';
import {Pool} from 'pg';
import {randomUUID} from 'node:crypto';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {processDataOperation,type OperationRow} from './process';
import {dataStorage} from './storage';
import type {DataSnapshot} from './model';
import {getCourseMedia} from '@/features/courses/media-storage';
import {drainTransferredRecordingCleanup} from './recording-cleanup';
export function startDataWorker(){
 if(!isFeatureEnabled('course_space_v2'))return {close:async()=>{}};
 const pool=new Pool({connectionString:process.env.DATABASE_WORKER_URL??process.env.DATABASE_URL,max:2});
 const storage=dataStorage();let stopped=false,timer:ReturnType<typeof setTimeout>|undefined;let active:Promise<void>|undefined;
 async function tick(){try{
  const token=randomUUID();const op=(await pool.query<OperationRow&{storage_settle_at:string|null}>('SELECT * FROM claim_learning_data_v1($1)',[token])).rows[0];
  if(op){
   const key=`learning-exports/${op.learner_id}/${op.id}.zip`;
   // A session lock prevents two recovered leases from performing cleanup concurrently.
   const client=await pool.connect();
   try{await client.query('SELECT pg_advisory_lock(hashtextextended($1,0))',['data-operation:'+op.id]);
    const live=async()=>{const r=await client.query("UPDATE learning_data_operations SET lease_until=now()+interval '10 minutes' WHERE id=$1 AND lease_token=$2 AND state='running' RETURNING id",[op.id,token]);if(!r.rowCount)throw Error('lease_lost');};
    await live();
    if(op.kind!=='delete')await client.query("UPDATE learning_data_operations SET object_key=$2,expires_at=coalesce(expires_at,now()+interval '24 hours') WHERE id=$1 AND lease_token=$3",[op.id,key,token]);
    await processDataOperation(op,{
     snapshot:async()=>{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');try{const result=(await client.query<{snapshot:DataSnapshot}>('SELECT snapshot_learning_data_v1($1) AS snapshot',[op.id])).rows[0].snapshot;await client.query('COMMIT');const images:Record<string,string>={};const visuals=[...result.courses.flatMap(c=>(c.records.learning_visuals??[]) as Array<{id:string;workspace_id:string;image_key?:string}>),...((result.personal.learning_visuals??[]) as Array<{id:string;workspace_id:string;image_key?:string}>)];for(const visual of visuals){if(!visual.image_key||visual.image_key!==`course-media/${visual.workspace_id}/${visual.id}/visual.png`)continue;try{images[visual.id]='data:image/png;base64,'+(await getCourseMedia(visual.image_key)).toString('base64');}catch{/* The archive manifest identifies missing media without dropping other notes. */}}const definitions:Record<string,NoteVisualDefinition>={};for(const course of result.courses)for(const visual of (course.records.course_note_visuals??[]) as Array<{id:string;static_svg?:string;definition?:NoteVisualDefinition}>){if(!visual.static_svg||!visual.definition)continue;try{const {default:sharp}=await import('sharp');images[visual.id]='data:image/png;base64,'+(await sharp(Buffer.from(visual.static_svg)).resize({width:1800,height:8192,fit:'inside'}).png().toBuffer()).toString('base64');definitions[visual.id]=visual.definition;}catch{/* Keep other exported notes and report the missing visual in the manifest. */}}return {...result,visualImages:images,visualDefinitions:definitions};}catch(e){await client.query('ROLLBACK');throw e;}},
     writeArchive:async bytes=>{await live();await storage.write(key,bytes);},
     removeCourse:async id=>{await live();await storage.removeCourse(id);},
     removePrivatePrefix:async prefix=>{await live();await storage.removePrefix(prefix);},
     removeTransferredRecordings:async()=>{
      if(op.storage_settle_at&&new Date(op.storage_settle_at).getTime()>Date.now())return;
      await drainTransferredRecordingCleanup({
       load:async()=>{await live();return (await client.query<{object_key:string}>('SELECT * FROM recording_cleanup_batch_v1($1,$2)',[op.id,token])).rows.map(r=>r.object_key);},
       remove:async keys=>{await live();await storage.remove(keys);},
       mark:async keys=>{await live();await client.query('SELECT finish_recording_cleanup_batch_v1($1,$2,$3)',[op.id,token,keys]);},
      });
     },
     finishDelete:async()=>{await live();
      const copies=await client.query<{id:string}>("SELECT id FROM learning_data_operations WHERE learner_id=$1 AND kind<>'delete' AND expires_at<=now() ORDER BY id",[op.learner_id]);
      for(const copy of copies.rows){const lock='data-operation:'+copy.id;await client.query('SELECT pg_advisory_lock(hashtextextended($1,0))',[lock]);try{
       const row=(await client.query<{object_key:string|null}>('SELECT object_key FROM learning_data_operations WHERE id=$1',[copy.id])).rows[0];
       if(row?.object_key)await storage.remove([row.object_key]);
       await client.query("UPDATE learning_data_operations SET state='expired',object_key=NULL WHERE id=$1",[copy.id]);
      }finally{await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[lock]);}}
      if(op.storage_settle_at&&new Date(op.storage_settle_at).getTime()>Date.now()){await client.query("UPDATE learning_data_operations SET state='queued',run_after=storage_settle_at,lease_token=NULL WHERE id=$1 AND lease_token=$2",[op.id,token]);return false;}await client.query('SELECT finish_learning_delete_v1($1)',[op.id]);},
     complete:async()=>{await live();await client.query("UPDATE learning_data_operations SET state='complete',error=NULL,finished_at=now(),object_key=$3,expires_at=CASE WHEN kind='delete' THEN NULL ELSE coalesce(expires_at,now()+interval '24 hours') END WHERE id=$1 AND lease_token=$2",[op.id,token,op.kind==='delete'?null:key]);},
     fail:async()=>{await client.query("UPDATE learning_data_operations SET state='failed',error=$3 WHERE id=$1 AND lease_token=$2 AND state='running'",[op.id,token,op.kind==='delete'?'删除未完成，数据已停止访问。请重试清理。':'导出未完成，请重试。']);},
    });
   }finally{await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',['data-operation:'+op.id]);client.release();}
  }
  const expired=await pool.query<{id:string;object_key:string}>("SELECT id,object_key FROM learning_data_operations WHERE kind<>'delete' AND expires_at<=now() AND object_key IS NOT NULL LIMIT 20");
  for(const row of expired.rows){const client=await pool.connect();const lock='data-operation:'+row.id;
   try{await client.query('SELECT pg_advisory_lock(hashtextextended($1,0))',[lock]);
    const current=(await client.query<{object_key:string|null}>("SELECT object_key FROM learning_data_operations WHERE id=$1 AND expires_at<=now()",[row.id])).rows[0];
    if(current?.object_key){await storage.remove([current.object_key]);await client.query("UPDATE learning_data_operations SET state='expired',object_key=NULL WHERE id=$1 AND expires_at<=now()",[row.id]);}
   }finally{await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[lock]);client.release();}}
 }catch(error){console.error('learning_data_worker_failed',error instanceof Error?error.name:'unknown');}finally{if(!stopped)timer=setTimeout(()=>{active=tick();},2000);}}
 active=tick();return {async close(){stopped=true;clearTimeout(timer);await active;await pool.end();}};
}
