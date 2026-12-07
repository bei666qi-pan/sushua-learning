import {isIP} from 'node:net';
import {capacityControl,CapacityError} from '@/features/capacity/server';
/** Shared sliding window; no process-local fallback on dependency failure. */
export async function allow(key:string,limit:number,windowMs:number):Promise<boolean>{
 if(!Number.isSafeInteger(limit)||limit<1||!Number.isSafeInteger(windowMs)||windowMs<1)throw Error('invalid_rate_limit');
 try{return await (await capacityControl()).allow(key,limit,windowMs);}catch{throw new CapacityError();}
}
/** Enable only behind this many append/overwrite proxies, with direct origin access blocked. */
export function clientIp(req:Request):string{
 const hops=Number(process.env.TRUSTED_PROXY_HOPS??0);
 if(!Number.isInteger(hops)||hops<1||hops>8)return 'unattributed';
 const chain=(req.headers.get('x-forwarded-for')??'').split(',').map(x=>x.trim());
 const ip=chain.at(-hops);
 return ip&&isIP(ip)?ip:'unattributed';
}
