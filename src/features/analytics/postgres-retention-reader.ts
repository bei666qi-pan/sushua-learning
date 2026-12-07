import type {Pool,PoolClient} from 'pg';
import {calculateLearningRetention} from './learning-retention';

/** Server-only adapter. Supply an aggregate-EXECUTE-only pool after admin
 * authorization; this module does not grant access or provide an HTTP route. */
export function createPostgresRetentionReader(pool:Pick<Pool,'connect'>,now:()=>Date=()=>new Date()){
  return {async read(input:{from:string;to:string}){
    const from=input.from,to=input.to,asOf=now().toISOString();
    const template=calculateLearningRetention({events:[],cohortFrom:from,cohortTo:to,asOf});
    let client:PoolClient|undefined;
    try{
      client=await pool.connect();
      await client.query('BEGIN READ ONLY');
      await client.query("SET LOCAL statement_timeout='5s'");
      const result=await client.query('SELECT admin_learning_retention_v1($1::date,$2::date,$3::timestamptz) AS result',[from,to,asOf]);
      if(result.rows.length!==1)throw new Error('invalid_retention_result');
      const raw=result.rows[0].result;
      if(!record(raw)||raw.schemaVersion!==1||raw.basis!==template.basis||raw.timeZone!==template.timeZone
        ||!Array.isArray(raw.cohorts)||raw.cohorts.length!==template.cohorts.length)throw new Error('invalid_retention_result');
      const cohorts=template.cohorts.map((expected,index)=>{
        const row=raw.cohorts[index];
        if(!record(row)||row.day!==expected.day||!Number.isSafeInteger(row.learners)||row.learners<0
          ||row.smallSample!==(row.learners<20)||!Array.isArray(row.retention)||row.retention.length!==3)
          throw new Error('invalid_retention_result');
        const retention=expected.retention.map((window,i)=>{
          const value=row.retention[i];
          if(!record(value)||value.day!==window.day||value.state!==window.state)throw new Error('invalid_retention_result');
          if(window.state==='pending'){
            if(value.retained!==null||value.rate!==null)throw new Error('invalid_retention_result');
            return window;
          }
          if(!Number.isSafeInteger(value.retained)||value.retained<0||value.retained>row.learners)
            throw new Error('invalid_retention_result');
          const rate=row.learners?value.retained/row.learners:null;
          if(rate===null?value.rate!==null:typeof value.rate!=='number'||!Number.isFinite(value.rate)||Math.abs(rate-value.rate)>1e-12)
            throw new Error('invalid_retention_result');
          return {day:window.day,state:window.state,retained:value.retained as number,rate};
        });
        return {day:expected.day,learners:row.learners as number,smallSample:row.learners<20,retention};
      });
      await client.query('COMMIT');
      return {...template,cohorts};
    }catch{
      if(client)await client.query('ROLLBACK').catch(()=>undefined);
      throw new Error('retention_unavailable');
    }finally{client?.release();}
  }};
}

// JSON from the database is untrusted at this boundary.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function record(value:unknown):value is Record<string,any>{return !!value&&typeof value==='object'&&!Array.isArray(value);}
