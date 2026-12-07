export type Section<T>={state:'ready'|'unavailable'|'not_connected';data:T|null};
export function reportRange(days:number,now=new Date()){
 if(![1,7,30,90].includes(days))throw Error('invalid_range');
 const day=86400000,offset=8*3600000,to=now.getTime(),from=Math.floor((to+offset)/day)*day-offset-(days-1)*day;
 return {from:new Date(from).toISOString(),to:now.toISOString(),previousFrom:new Date(from-days*day).toISOString(),previousTo:new Date(to-days*day).toISOString()};
}
export function changeRate(current:number|null,previous:number|null){return current==null||previous==null||previous===0?null:(current-previous)/previous;}
export async function loadSections<T extends Record<string,()=>Promise<unknown>>>(loaders:T):Promise<{[K in keyof T]:Section<Awaited<ReturnType<T[K]>>>}>{
 const entries=await Promise.all(Object.entries(loaders).map(async([key,load])=>{try{return [key,{state:'ready',data:await load()}];}catch(e){return [key,{state:e instanceof Error&&e.message==='not_configured'?'not_connected':'unavailable',data:null}];}}));
 return Object.fromEntries(entries);
}
