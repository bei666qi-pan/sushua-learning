const DAY=86_400_000;
const CHINA_OFFSET=8*3_600_000;
const WINDOWS=[1,7,30] as const;

type LearningEvent={learnerId:string;occurredAt:string};
type RetentionWindow={day:1|7|30;state:'observed'|'pending';retained:number|null;rate:number|null};

/** Input must contain all available persisted learning history, not just the
 * requested cohort range. Login/page-view events are not learning evidence.
 * This pure reducer returns no learner identifiers or source content. */
export function calculateLearningRetention(input:{
  events:readonly LearningEvent[];cohortFrom:string;cohortTo:string;asOf:string;
}){
  const from=calendarDay(input.cohortFrom),to=calendarDay(input.cohortTo);
  const asOf=instant(input.asOf),today=Math.floor((asOf+CHINA_OFFSET)/DAY);
  if(to<=from||to-from>366||to>today+1)throw new Error('invalid_retention_range');
  const activity=new Map<string,Set<number>>();
  for(const event of input.events){
    if(typeof event.learnerId!=='string'||!event.learnerId.trim()||event.learnerId.length>200)
      throw new Error('invalid_retention_learner');
    const at=instant(event.occurredAt);
    if(at>asOf)continue;
    const day=Math.floor((at+CHINA_OFFSET)/DAY);
    const days=activity.get(event.learnerId)??new Set<number>();
    days.add(day);activity.set(event.learnerId,days);
  }
  const groups=new Map<number,Set<number>[]>();
  for(const days of activity.values()){
    let first=Infinity;for(const day of days)first=Math.min(first,day);
    if(first<from||first>=to)continue;
    const members=groups.get(first)??[];members.push(days);groups.set(first,members);
  }
  const cohorts=[];
  for(let day=from;day<to;day++){
    const members=groups.get(day)??[];
    const retention:RetentionWindow[]=WINDOWS.map(offset=>{
      if(day+offset>=today)return {day:offset,state:'pending',retained:null,rate:null};
      const retained=members.filter(days=>days.has(day+offset)).length;
      return {day:offset,state:'observed',retained,rate:members.length?retained/members.length:null};
    });
    cohorts.push({day:new Date(day*DAY).toISOString().slice(0,10),learners:members.length,
      smallSample:members.length<20,retention});
  }
  return {schemaVersion:1 as const,basis:'first_recorded_learning_day' as const,timeZone:'Asia/Shanghai' as const,
    asOf:new Date(asOf).toISOString(),cohorts};
}

function calendarDay(value:string){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new Error('invalid_retention_date');
  const at=Date.parse(`${value}T00:00:00.000Z`);
  if(!Number.isFinite(at)||new Date(at).toISOString().slice(0,10)!==value)throw new Error('invalid_retention_date');
  return at/DAY;
}

function instant(value:string){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value))
    throw new Error('invalid_retention_timestamp');
  const at=Date.parse(value);
  if(!Number.isFinite(at)||new Date(at).toISOString()!==value.replace(/(?<!\.[0-9]{3})Z$/,'.000Z'))
    throw new Error('invalid_retention_timestamp');
  return at;
}
