import {randomBytes} from 'node:crypto';
import type {Pool} from 'pg';
import type {AdminLoginGate} from './admin-login';
import {hashAdminSessionToken} from './admin-session';

/** Trusted server auth connection only. Caller supplies password verification;
 * SQL rechecks and consumes admission atomically when creating the session. */
export function createPostgresAdminLogin(pool:Pick<Pool,'connect'>,credentialVersion:string){
  if(!/^[a-zA-Z0-9._-]{1,128}$/.test(credentialVersion))throw new Error('admin_credentials_unavailable');
  async function query(sql:string,values:unknown[]){
    const c=await pool.connect();
    try{
      await c.query('BEGIN');await c.query("SET LOCAL statement_timeout='5s'");
      const result=await c.query(sql,values);await c.query('COMMIT');return result;
    }catch{await c.query('ROLLBACK').catch(()=>undefined);throw new Error('admin_session_unavailable');}
    finally{c.release();}
  }
  const gate:AdminLoginGate={
    async acquire(id){return (await query('SELECT acquire_admin_login_gate_v1($1) AS allowed',[id])).rows[0]?.allowed===true;},
    async valid(id){return (await query('SELECT EXISTS(SELECT 1 FROM admin_login_gate WHERE singleton AND lease_id=$1 AND lease_until>clock_timestamp()) AS allowed',[id])).rows[0]?.allowed===true;},
    async release(id){await query('SELECT release_admin_login_gate_v1($1)',[id]);},
  };
  return {gate,sessions:{async issue(lease:string){
    const token=randomBytes(32).toString('hex');
    const result=await query('SELECT issue_admin_session_v1($1,$2,$3) AS expires_at',[lease,hashAdminSessionToken(token),credentialVersion]);
    const expiry=result.rows[0]?.expires_at;
    if(!(expiry instanceof Date)||!Number.isFinite(expiry.getTime()))throw new Error('admin_session_unavailable');
    return {token,expiresAt:expiry.toISOString()};
  }}};
}
