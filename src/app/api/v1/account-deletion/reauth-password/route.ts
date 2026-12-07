import {withRequestLanguage} from '@/i18n/generation';
import {getAuthServer} from '@/features/auth/server';
import {getAuthEnergyPool} from '@/features/energy/auth-effects';
import {capacityControl} from '@/features/capacity/server';
import {accountDeletionProofServer} from '@/features/auth/account-deletion-proof-server';
import {verifyDeletionPassword} from '@/features/auth/account-deletion-password';
import {createAccountDeletionReauthHandler} from '@/features/auth/account-deletion-reauth-api';
import {guestMergeTestEnabled} from '@/features/auth/guest-isolation';

export const runtime='nodejs';
export const dynamic='force-dynamic';
 function postInLanguage(request:Request){
 const enabled=guestMergeTestEnabled(request,process.env.APP_URL,process.env.ACCOUNT_DELETION_TEST==='1');
 if(!enabled)return Response.json({error:{code:'not_found'}},{status:404,headers:{'cache-control':'no-store'}});
 const auth=getAuthServer();
 return createAccountDeletionReauthHandler({
  enabled,
  identity:async incoming=>{
   const session=await auth.api.getSession({headers:incoming.headers});
   if(!session?.user||!session.session)return null;
   await getAuthEnergyPool().query('SELECT assert_user_access_v1($1)',[session.user.id]);
   return {userId:session.user.id,sessionId:session.session.id};
  },
  allow:async userId=>(await capacityControl()).allow(`account-deletion-password:${userId}`,5,15*60*1000),
  verifyPassword:(incoming,password)=>verifyDeletionPassword(auth.api,incoming.headers,password),
  issue:identity=>accountDeletionProofServer().issue(identity),
 })(request);
}

export const POST = withRequestLanguage(postInLanguage);
