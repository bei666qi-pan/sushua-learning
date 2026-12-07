import {createHash} from 'node:crypto';
import {createAdminPasswordVerifier} from './admin-password';

/** Contains secrets. Server-only configuration; never serialize into props or
 * responses. Separate usernames are necessary but do not prove database grants. */
export function readAdminServerConfig(env:Record<string,string|undefined>){
  if(env.FEATURE_ADMIN_CONSOLE!=='true')return null;
  try{
    const origin=new URL(env.APP_URL??'');
    if(origin.protocol!=='https:'||origin.origin!==env.APP_URL)throw new Error();
    const passwordHash=env.ADMIN_PASSWORD_HASH??'';
    createAdminPasswordVerifier(passwordHash);
    const auth=new URL(env.ADMIN_AUTH_DATABASE_URL??''),analytics=new URL(env.ADMIN_ANALYTICS_DATABASE_URL??'');
    for(const url of [auth,analytics]){
      if(!['postgres:','postgresql:'].includes(url.protocol)||!url.hostname||!url.username||url.pathname==='/')throw new Error();
    }
    if(auth.username===analytics.username)throw new Error();
    const credentialVersion=createHash('sha256').update('sushua.admin-credential.v1\n').update(passwordHash).digest('hex');
    return {origin:origin.origin,passwordHash,credentialVersion,authDatabaseUrl:auth.toString(),analyticsDatabaseUrl:analytics.toString()};
  }catch{throw new Error('admin_configuration_unavailable');}
}
