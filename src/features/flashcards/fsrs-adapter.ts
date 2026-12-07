import {createHash} from 'node:crypto';
import {createEmptyCard,fsrs,generatorParameters,FSRSVersion,Rating,type Card,type ReviewLog,type FSRSParameters} from 'ts-fsrs';

export type ReviewRating='again'|'hard'|'good'|'easy';
export type ReviewCard=Omit<Card,'due'|'last_review'>&{due:string;last_review?:string};
export type ReviewEvidence={
  schemaVersion:1;
  fsrsVersion:string;
  parameters:FSRSParameters;
  parametersHash:string;
  rating:ReviewRating;
  reviewedAt:string;
  before:ReviewCard;
  after:ReviewCard;
  schedulerLog:Omit<ReviewLog,'due'|'review'>&{due:string;review:string};
};
const ratings={again:Rating.Again,hard:Rating.Hard,good:Rating.Good,easy:Rating.Easy} as const;

/** Server-only scheduling seam. Persistence/idempotency belongs to the review transaction. */
export function createFsrsScheduler(){
  if(FSRSVersion!=='v5.4.2 using FSRS-6.0')throw new Error('unsupported_fsrs_version');
  // No random fuzz: the same persisted inputs must replay identically on any device.
  const parameters=generatorParameters({enable_fuzz:false});
  const parametersHash=createHash('sha256').update(canonical({fsrsVersion:FSRSVersion,parameters})).digest('hex');
  const scheduler=fsrs(parameters);
  function review(value:ReviewCard,event:{rating:ReviewRating;reviewedAt:string}):ReviewEvidence{
    if(!Object.hasOwn(ratings,event.rating))throw new Error('invalid_fsrs_rating');
    const before=readCard(value),now=readTime(event.reviewedAt);
    if(before.last_review ? now.getTime()<=new Date(before.last_review).getTime() : now.getTime()<new Date(before.due).getTime())
      throw new Error('fsrs_review_out_of_order');
    const {card,log}=scheduler.next({...before,due:new Date(before.due),...(before.last_review?{last_review:new Date(before.last_review)}:{})},now,ratings[event.rating]);
    return {schemaVersion:1,fsrsVersion:FSRSVersion,parameters:structuredClone(parameters),parametersHash,
      rating:event.rating,reviewedAt:now.toISOString(),before,after:serializeCard(card),
      schedulerLog:{...log,due:log.due.toISOString(),review:log.review.toISOString()}};
  }
  return {
    create(at:string):ReviewCard{return serializeCard(createEmptyCard(readTime(at)));},
    review,
    replay(initial:ReviewCard,logs:readonly ReviewEvidence[]):ReviewCard{
      let state=readCard(initial);
      for(const log of logs){
        try{
          const expected=review(state,{rating:log.rating,reviewedAt:log.reviewedAt});
          if(canonical(expected)!==canonical(log))throw new Error('mismatch');
          state=expected.after;
        }catch{throw new Error('fsrs_replay_mismatch');}
      }
      return structuredClone(state);
    },
  };
}

function serializeCard(card:Card):ReviewCard{
  const {due,last_review,...fields}=card;
  return {...fields,due:due.toISOString(),...(last_review?{last_review:last_review.toISOString()}:{})};
}
function readCard(value:ReviewCard):ReviewCard{
  try{
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();
    for(const field of ['reps','lapses','learning_steps','elapsed_days','scheduled_days'] as const)
      if(!Number.isSafeInteger(value[field])||value[field]<0)throw new Error();
    if(!Number.isFinite(value.stability)||value.stability<0||value.stability>36500
      ||!Number.isFinite(value.difficulty)||value.difficulty<0||value.difficulty>10
      ||![0,1,2,3].includes(value.state)||value.lapses>value.reps)throw new Error();
    if(value.reps===0){
      if(value.state!==0||value.stability!==0||value.difficulty!==0||value.last_review!==undefined)throw new Error();
    }else if(value.state===0||value.stability<=0||value.difficulty<1||!value.last_review)throw new Error();
    const due=readTime(value.due),last=value.last_review===undefined?undefined:readTime(value.last_review);
    if(last&&due.getTime()<=last.getTime())throw new Error();
    return serializeCard({...value,due,last_review:last});
  }catch{throw new Error('invalid_fsrs_card');}
}
function readTime(value:string):Date{
  if(typeof value!=='string')throw new Error('invalid_fsrs_time');
  const parts=/^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if(!parts)throw new Error('invalid_fsrs_time');
  const [,year,month,day]=parts;
  const calendar=new Date(Date.UTC(Number(year),Number(month)-1,Number(day)));
  const date=new Date(value);
  if(Number(year)<1970||calendar.getUTCFullYear()!==Number(year)||calendar.getUTCMonth()!==Number(month)-1
    ||calendar.getUTCDate()!==Number(day)||!Number.isFinite(date.getTime()))throw new Error('invalid_fsrs_time');
  return date;
}
function canonical(value:unknown):string{
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value!==null&&typeof value==='object')return '{'+Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>JSON.stringify(key)+':'+canonical(item)).join(',')+'}';
  return JSON.stringify(value);
}
