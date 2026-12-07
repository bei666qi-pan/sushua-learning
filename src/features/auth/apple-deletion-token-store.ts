import {symmetricEncrypt} from 'better-auth/crypto';
import type {Pool} from 'pg';
type Identity={userId:string;sessionId:string};

/** Recheck the live session and exact linked Apple identity before persisting an encrypted token. */
export async function storeAppleDeletionToken(pool:Pool,identity:Identity,subject:string,refreshToken:string,secret:string){
 const encrypted=await symmetricEncrypt({key:secret,data:refreshToken});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const active=await client.query('SELECT id FROM auth_sessions WHERE id=$1 AND user_id=$2 AND expires_at>now() FOR UPDATE',[identity.sessionId,identity.userId]);
  if(!active.rowCount){await client.query('ROLLBACK');return false;}
  await client.query('SELECT assert_user_access_v1($1)',[identity.userId]);
  const updated=await client.query("UPDATE auth_accounts SET refresh_token_ciphertext=$3,updated_at=now() WHERE user_id=$1 AND provider_id='apple' AND account_id=$2 RETURNING id",[identity.userId,subject,encrypted]);
  if(updated.rowCount!==1){await client.query('ROLLBACK');return false;}
  await client.query('COMMIT');return true;
 }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
 finally{client.release();}
}
