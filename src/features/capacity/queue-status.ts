/** Anonymous snapshot only: never send another learner's identity to the browser. */
export type QueueStatus={reason:'capacity'|'scheduled';since:string;aheadPeople?:number|null;aheadTasks?:number;estimate?:{minSeconds:number;maxSeconds:number}|null;asOf?:string};
export type QueueSnapshot={aheadPeople:number|null;aheadTasks:number;runningTasks:number;samples:number;p50Seconds:number|null;p90Seconds:number|null;lastFinishedAt:string|null;asOf:string};
export function queueEstimate(snapshot:QueueSnapshot,availability:{onlineWorkers:number;globalLimit:number|null;paused:boolean},now=Date.now()):QueueStatus['estimate']{
 const {p50Seconds:median,p90Seconds:slow}=snapshot;
 const last=Date.parse(snapshot.lastFinishedAt??''),asOf=Date.parse(snapshot.asOf);
 if(availability.paused||availability.onlineWorkers<1||!availability.globalLimit||snapshot.samples<8||!Number.isFinite(last)||now-last>120000||!Number.isFinite(asOf)||now-asOf>30000
  ||median===null||slow===null||!Number.isFinite(median)||!Number.isFinite(slow)||median<=0||slow<median||!Number.isSafeInteger(snapshot.aheadTasks)||snapshot.aheadTasks<0)return null;
 const concurrency=Math.max(1,Math.min(availability.globalLimit,Math.max(snapshot.runningTasks,availability.onlineWorkers)));
 const waves=Math.ceil((snapshot.aheadTasks+1)/concurrency);
 const minSeconds=Math.max(10,Math.ceil(waves*median));
 return {minSeconds,maxSeconds:Math.max(minSeconds+15,Math.ceil(waves*slow))};
}
/** Round to readable ranges; this is a fresh estimate, never a ticking countdown. */
export function queueTimeLabel(estimate:QueueStatus['estimate']):string{
 if(!estimate)return '暂无法估算';
 const {minSeconds:low,maxSeconds:high}=estimate;
 if(high<60)return '不到 1 分钟';
 if(high<3600){const min=Math.max(1,Math.floor(low/60)),max=Math.max(min,Math.ceil(high/60));return min===max?`约 ${max} 分钟`:`约 ${min}–${max} 分钟`;}
 const min=Math.max(1,Math.floor(low/3600)),max=Math.max(min,Math.ceil(high/3600));return min===max?`约 ${max} 小时`:`约 ${min}–${max} 小时`;
}
