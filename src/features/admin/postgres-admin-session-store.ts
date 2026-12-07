import type {Pool} from 'pg';
import type {AdminSessionStore} from './admin-session';

/** Dedicated admin-auth pool only; do not grant these table rights to the
 * normal Web/learner connection. Passwords and raw session tokens never enter. */
export function createPostgresAdminSessionStore(pool:Pick<Pool,'connect'>):AdminSessionStore{
  async function query(sql:string,values:unknown[]){
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s'");
      const result=await client.query(sql,values);
      await client.query('COMMIT');return result;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
    finally{client.release();}
  }
  function validate(hash:string){if(!/^[a-f0-9]{64}$/.test(hash))throw new Error('invalid_admin_session_digest');}
  return {
    async create(hash,row){
      validate(hash);
      await query('INSERT INTO admin_sessions(token_hash,credential_version,expires_at) VALUES($1,$2,$3)',[hash,row.credentialVersion,row.expiresAt]);
    },
    async read(hash){
      validate(hash);
      const result=await query('SELECT credential_version,expires_at FROM admin_sessions WHERE token_hash=$1 AND expires_at>clock_timestamp()',[hash]);
      const row=result.rows[0];
      return row?{credentialVersion:row.credential_version,expiresAt:row.expires_at.toISOString()}:null;
    },
    async revoke(hash){validate(hash);await query('DELETE FROM admin_sessions WHERE token_hash=$1',[hash]);},
  };
}
