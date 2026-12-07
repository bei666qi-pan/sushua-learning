export type AlertState={since:number|null;active:boolean};
export function nextAlert(previous:AlertState|null,condition:boolean,now:number):AlertState{
 if(!condition)return {since:null,active:false};
 const since=previous?.since??now;return {since,active:now-since>=30000};
}
export function queueConditions(data:{waiting:number;delayed:number;oldestWaitSeconds:number|null;recentSamples:number;recentFailureRate:number|null},workers:number){
 return {worker_offline:data.waiting+data.delayed>0&&workers===0,queue_wait:(data.oldestWaitSeconds??0)>300,failure_rate:data.recentSamples>=20&&(data.recentFailureRate??0)>.1};
}
