import {createHmac,timingSafeEqual} from 'node:crypto';
export const INVITATION_COOKIE='sushua.invitation';
export function invitationToken(code:string,secret:string,now=Date.now()){
 const value=`${code}.${Math.floor(now/1000)+7*86400}`;
 return value+'.'+createHmac('sha256',secret).update(value).digest('hex');
}
export function readInvitation(headers:Headers,secret:string,now=Date.now()):string|undefined{
 const token=(headers.get('cookie')??'').split(';').map(p=>p.trim()).find(p=>p.startsWith(INVITATION_COOKIE+'='))?.slice(INVITATION_COOKIE.length+1);
 if(!token)return;
 const [code,expiry,signature,...rest]=token.split('.');
 if(rest.length||!/^[a-f0-9]{32}$/.test(code)||!/^\d{10}$/.test(expiry)||Number(expiry)<=now/1000||Number(expiry)>now/1000+7*86400+60||!/^[a-f0-9]{64}$/.test(signature??''))return;
 const expected=createHmac('sha256',secret).update(`${code}.${expiry}`).digest();
 if(timingSafeEqual(expected,Buffer.from(signature,'hex')))return code;
}
