import {createOperationalEvents} from '@/features/operations/events';
import {getDb} from '@/lib/db';
import {Pool} from 'pg';
import {createAdminOperationsHandler} from './operations-api';
import {createPostgresRetentionReader} from '../analytics/postgres-retention-reader';
let pool:Pool|undefined;
function analytics(){
 if(pool)return pool;
 const connectionString=process.env.ADMIN_ANALYTICS_DATABASE_URL;
 if(!connectionString)throw new Error('analytics_unavailable');
 pool=new Pool({connectionString,max:2,connectionTimeoutMillis:5000,statement_timeout:5000});
 pool.on('error',()=>console.error('admin_analytics_unavailable'));
 return pool;
}
export function operationsHandler(kind:'operations'|'feedback'){
 return createAdminOperationsHandler({kind,token:process.env.ADMIN_TOKEN,read:async(value)=>{
  const db=analytics();
  if(kind==='feedback')return (await db.query('SELECT admin_feedback_v1($1) AS data',[value])).rows[0].data;
  const data=(await db.query('SELECT admin_operations_v1($1) AS data',[value])).rows[0].data;
  // Reuse existing learning retention definition; page views are not learning evidence.
  const chinaNow=new Date(Date.now()+8*3600000),to=new Date(chinaNow.getTime()+86400000).toISOString().slice(0,10);
  const from=new Date(chinaNow.getTime()-(value-1)*86400000).toISOString().slice(0,10);
  return {...data,clientAndBankEvents:createOperationalEvents(getDb()).read(value),retention:await createPostgresRetentionReader(db).read({from,to})};
 }});
}
