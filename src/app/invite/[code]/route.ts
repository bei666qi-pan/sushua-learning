import {getAuthEnergyPool} from '@/features/energy/auth-effects';
import {INVITATION_COOKIE,invitationToken,readInvitation} from '@/features/energy/invitation';
import {readAuthServerConfig} from '@/features/auth/server-config';
export const runtime='nodejs';
export async function GET(request:Request,{params}:{params:Promise<{code:string}>}){
 const {code}=await params;const config=readAuthServerConfig();
 const response=new Response(null,{status:303,headers:{location:new URL('/login?mode=register&next=%2Fhome',request.url).toString(),'cache-control':'no-store'}});
 if(!/^[a-f0-9]{32}$/.test(code)||readInvitation(request.headers,config.secret))return response;
 const inviter=(await getAuthEnergyPool().query('SELECT energy_inviter_v1($1) AS id',[code])).rows[0].id;
 if(inviter)response.headers.append('set-cookie',`${INVITATION_COOKIE}=${invitationToken(code,config.secret)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${new URL(request.url).protocol==='https:'?'; Secure':''}`);
 return response;
}
