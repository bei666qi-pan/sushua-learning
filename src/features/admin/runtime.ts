import {Pool} from 'pg';
import {readAdminServerConfig} from './server-config';
import {createAdminPasswordVerifier} from './admin-password';
import {createPostgresAdminLogin} from './postgres-admin-login';
import {createAdminLogin} from './admin-login';
import {createAdminSessions} from './admin-session';
import {createPostgresAdminSessionStore} from './postgres-admin-session-store';
import {createAdminAuthApi} from './admin-auth-api';
import {createAdminRetentionHandler} from './admin-retention-api';
import {createPostgresRetentionReader} from '../analytics/postgres-retention-reader';

/** Server process singleton owner should call once, and close during shutdown.
 * No route is registered here. Disabled configuration constructs no pools. */
export function createAdminRuntime(env:Record<string,string|undefined>,onError:(code:'admin_database_unavailable')=>void=code=>console.error(code)){
  const config=readAdminServerConfig(env);if(!config)return null;
  const auth=new Pool({connectionString:config.authDatabaseUrl,max:2,connectionTimeoutMillis:5000});
  const analytics=new Pool({connectionString:config.analyticsDatabaseUrl,max:2,connectionTimeoutMillis:5000});
  // pg emits idle-client failures on Pool, outside request promise chains.
  // Never forward the underlying error/connection details to diagnostics.
  const reportPoolError=()=>{try{onError('admin_database_unavailable');}catch{console.error('admin_diagnostic_unavailable');}};
  auth.on('error',reportPoolError);analytics.on('error',reportPoolError);
  const login=createAdminLogin({...createPostgresAdminLogin(auth,config.credentialVersion),verifier:createAdminPasswordVerifier(config.passwordHash)});
  const sessions=createAdminSessions({store:createPostgresAdminSessionStore(auth),credentialVersion:config.credentialVersion});
  const handlers=createAdminAuthApi({origin:config.origin,login:login.login,revoke:sessions.revoke});
  const reader=createPostgresRetentionReader(analytics);
  let closed=false;
  return {
    login:handlers.login,logout:handlers.logout,verify:sessions.verify,
    retention:createAdminRetentionHandler({verify:sessions.verify,read:reader.read}),
    async close(){if(closed)return;closed=true;await Promise.all([auth.end(),analytics.end()]);},
  };
}
