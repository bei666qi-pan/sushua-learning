import type {Pool} from 'pg';
import {parseModelRoutingConfig} from '../ai/model-routing-config';

/** Dedicated settings connection. Call save only after admin authorization and
 * the required provider probe; this storage adapter does neither itself. */
export function createPostgresAdminAiSettings(pool:Pick<Pool,'connect'>){
  async function query(sql:string,values:unknown[]=[]){
    try{
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        await client.query("SET LOCAL statement_timeout='5s'");
        const result=await client.query(sql,values);
        await client.query('COMMIT');return result;
      }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
      finally{client.release();}
    }catch(error){
      if(error instanceof Error&&'code' in error&&error.code==='P0001'&&['admin_ai_version_conflict','tutor_budget_policy_missing'].includes(error.message))throw new Error(error.message);
      throw new Error('admin_ai_settings_unavailable');
    }
  }
  return {
    async read(){
      const row=(await query('SELECT version,routing FROM admin_ai_settings WHERE singleton')).rows[0];
      if(!row)return null;
      try{
        if(!Number.isSafeInteger(row.version)||row.version<1)throw new Error();
        return {version:row.version as number,routing:parseModelRoutingConfig(row.routing)};
      }catch{throw new Error('admin_ai_settings_unavailable');}
    },
    async save(baseVersion:number,value:unknown){
      let routing;
      try{
        if(!Number.isInteger(baseVersion)||baseVersion<0||baseVersion>=2147483647)throw new Error();
        routing=parseModelRoutingConfig(value);
      }catch{throw new Error('invalid_admin_ai_routing');}
      const row=(await query('SELECT save_admin_ai_routing_v1($1,$2) AS version',[baseVersion,JSON.stringify(routing)])).rows[0];
      if(!row||row.version!==baseVersion+1)throw new Error('admin_ai_settings_unavailable');
      return row.version as number;
    },
  };
}
