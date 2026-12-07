export function retryDelayMs(attempt:number,retryAfterMs=1000,random:()=>number=Math.random){
 const exponential=Math.min(60000,1000*2**Math.max(0,attempt-1));
 return Math.max(retryAfterMs,Math.min(60000,Math.round(exponential*(1+random()*.5))));
}
export function readRetryAfterMs(value:string|null,now=Date.now()){
 if(!value)return 1000;
 const ms=/^\d+(\.\d+)?$/.test(value)?Number(value)*1000:Date.parse(value)-now;
 return Number.isFinite(ms)?Math.max(1000,Math.min(3600000,Math.ceil(ms))):1000;
}
