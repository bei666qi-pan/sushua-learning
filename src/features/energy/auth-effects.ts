import {Pool} from 'pg';
import {readAuthServerConfig} from '@/features/auth/server-config';
import {readInvitation} from './invitation';
import {guestClaimCapability} from '@/features/auth/guest-session';
let pool:Pool|undefined;
export function getAuthEnergyPool(){
 pool??=new Pool({connectionString:readAuthServerConfig().databaseURL,max:2,statement_timeout:5000});
 return pool;
}
export async function energyInviterForSignup(database:Pool,secret:string,headers?:Headers,guestSecret?:string){
 const capability=headers?.get('cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith('sushua.guest='))?.slice('sushua.guest='.length);
 const guest=guestSecret?guestClaimCapability(capability,guestSecret):{};
 const code=headers?readInvitation(headers,secret):undefined;
 if(!code)return guest;
 const inviter=(await database.query<{id:string|null}>('SELECT energy_inviter_v1($1) AS id',[code])).rows[0].id;
 return {...guest,...(inviter?{energyInviterId:inviter}:{})};
}
