export type RecentStudy={kind:'bank'|'practice'|'reviews';id:string;title:string;openedAt:number;attemptId?:string;versionId?:string;classroomId?:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function recentDestination(value:RecentStudy):string|null{
 if(!value||typeof value.title!=='string'||!Number.isFinite(value.openedAt))return null;
 if(value.kind==='bank')return value.id!=='demo'&&/^[a-zA-Z0-9_-]+$/.test(value.id)?`/b/${value.id}`:null;
 if(!uuid.test(value.id)||!['practice','reviews'].includes(value.kind))return null;
 if(value.attemptId&&!uuid.test(value.attemptId))return null;
 if(value.versionId&&!uuid.test(value.versionId))return null;
 if(value.classroomId&&!uuid.test(value.classroomId))return null;
 const params=new URLSearchParams();
 if(value.kind==='practice'){if(value.attemptId)params.set('attempt',value.attemptId);if(value.versionId)params.set('version',value.versionId);}
 return `${value.classroomId?`/classroom/${value.classroomId}`:`/${value.kind}/${value.id}`}${params.size?'?'+params.toString():''}`;
}
export function readRecentStudy(storage:Pick<Storage,'getItem'>,identity:string):RecentStudy|null{
 try{const value=JSON.parse(storage.getItem(`sushua:recent:v1:${identity}`)??'null');return value&&recentDestination(value)?value:null;}catch{return null;}
}
export function writeRecentStudy(storage:Pick<Storage,'setItem'>,identity:string,value:RecentStudy){
 if(!identity||!recentDestination(value))return;
 try{storage.setItem(`sushua:recent:v1:${identity}`,JSON.stringify({kind:value.kind,id:value.id,title:value.title.slice(0,200),openedAt:value.openedAt,...(value.classroomId?{classroomId:value.classroomId}:{}),...(value.attemptId?{attemptId:value.attemptId}:{}),...(value.versionId?{versionId:value.versionId}:{})}));}catch{/* Recent navigation is optional; answers have their own durable store. */}
}

export function canRememberStudy(kind:RecentStudy['kind'],learnerId:string|undefined,sessionLearnerId:string|null|undefined){
 return kind==='bank'||!!learnerId&&learnerId===sessionLearnerId;
}
