import {getAuthServer} from './server';
import {readAuthServerConfig} from './server-config';
import {getAuthEnergyPool} from '@/features/energy/auth-effects';
import {capacityControl} from '@/features/capacity/server';
import {accountDeletionAppleChallengeServer,accountDeletionProofServer} from './account-deletion-proof-server';
import {createAccountDeletionAppleHandler} from './account-deletion-apple-api';
import {verifyAppleDeletionIdentity} from './apple-deletion-identity';
import {exchangeAppleAuthorizationCode} from './apple-code-exchange';
import {guestMergeTestEnabled} from './guest-isolation';
import {storeAppleDeletionToken} from './apple-deletion-token-store';

export function accountDeletionAppleRoute(request:Request,challengeOnly:boolean){
 const enabled=guestMergeTestEnabled(request,process.env.APP_URL,process.env.ACCOUNT_DELETION_TEST==='1'&&process.env.AUTH_APPLE_IOS_ENABLED==='true');
 if(!enabled)return Promise.resolve(Response.json({error:{code:'not_found'}},{status:404,headers:{'cache-control':'no-store'}}));
 try{
  const config=readAuthServerConfig();if(!config.apple)throw Error('apple_config_missing');
  const apple=config.apple,auth=getAuthServer(),pool=getAuthEnergyPool();
  return createAccountDeletionAppleHandler({
   enabled,
   identity:async incoming=>{const session=await auth.api.getSession({headers:incoming.headers});if(!session?.user||!session.session)return null;await pool.query('SELECT assert_user_access_v1($1)',[session.user.id]);return {userId:session.user.id,sessionId:session.session.id};},
   allow:async userId=>(await capacityControl()).allow(`account-deletion-apple:${userId}`,10,15*60*1000),
   challenge:identity=>accountDeletionAppleChallengeServer().issue(identity),
   consume:(identity,nonce)=>accountDeletionAppleChallengeServer().consume(identity,nonce),
   verify:(token,nonce)=>verifyAppleDeletionIdentity({token,nonce,clientId:apple.clientId}),
   linked:async(userId,subject)=>(await pool.query("SELECT 1 FROM auth_accounts WHERE user_id=$1 AND provider_id='apple' AND account_id=$2",[userId,subject])).rowCount===1,
   exchange:(code,subject)=>exchangeAppleAuthorizationCode({clientId:apple.clientId,clientSecret:apple.clientSecret,code,expectedSubject:subject}),
   store:(identity,subject,token)=>storeAppleDeletionToken(pool,identity,subject,token,config.secret),
   issue:identity=>accountDeletionProofServer().issue(identity),
  })(request,challengeOnly);
 }catch{return Promise.resolve(Response.json({error:{code:'verification_unavailable',message:'暂时无法验证苹果账号，请稍后重试。'}},{status:503,headers:{'cache-control':'no-store'}}));}
}
