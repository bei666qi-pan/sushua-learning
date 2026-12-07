import type {EnergyKind} from './model';
// The v2 database policy freezes these six deployed features; local image work keeps its own legacy policy.
const ENERGY_KINDS=['chat','document','audio','questions','cards','speech'] as const;
/** User-facing units. Supplier receipts and internal prompt/tool use remain separate. */
export const USAGE_DIMENSIONS=['inputChars','outputChars','audioMs','images'] as const;
export type UsageDimension=typeof USAGE_DIMENSIONS[number];
export type UsageEvent={id:string;dimension:UsageDimension;quantity:number};
export type UsageTotals=Record<UsageDimension,number>;
export type UsageRates=Record<UsageDimension,{units:number;points:number}>;
const empty=():UsageTotals=>({inputChars:0,outputChars:0,audioMs:0,images:0});
const safeQuantity=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=86_400_000;

/** NFC and grapheme boundaries make user-visible characters independent of model tokenizers. */
export function visibleCharacters(text:string){
 if(typeof text!=='string')throw Error('invalid_energy_text');
 const canonical=text.normalize('NFC').replace(/\r\n?/g,'\n');
 let count=0;for(const _segment of new Intl.Segmenter('und',{granularity:'grapheme'}).segment(canonical))count++;return count;
}

/** Stable source/output identities make retries and shared parent requests idempotent. */
export function mergeUsageEvents(events:readonly UsageEvent[]):UsageTotals{
 const totals=empty(),seen=new Map<string,UsageEvent>();
 for(const event of events){
  if(!event||typeof event.id!=='string'||!event.id||event.id.length>240||!USAGE_DIMENSIONS.includes(event.dimension)||!safeQuantity(event.quantity))throw Error('invalid_energy_usage');
  const previous=seen.get(event.id);
  if(previous){if(previous.dimension!==event.dimension||previous.quantity!==event.quantity)throw Error('energy_usage_conflict');continue;}
  seen.set(event.id,event);totals[event.dimension]+=event.quantity;
  if(!safeQuantity(totals[event.dimension]))throw Error('invalid_energy_usage');
 }
 return totals;
}

/** Sum exact rational charges and round once per request, never once per internal step. */
export function usagePoints(totals:UsageTotals,rates:UsageRates,delivered:boolean){
 let numerator=0n,denominator=1n;
 for(const key of USAGE_DIMENSIONS){
  const value=totals[key],rate=rates[key];
  if(!safeQuantity(value))throw Error('invalid_energy_usage');
  if(!rate||!Number.isSafeInteger(rate.units)||rate.units<=0||rate.units>86_400_000||!Number.isSafeInteger(rate.points)||rate.points<0||rate.points>1_000_000)throw Error('invalid_energy_rate');
  numerator=numerator*BigInt(rate.units)+BigInt(value)*BigInt(rate.points)*denominator;
  denominator*=BigInt(rate.units);
 }
 if(!delivered)return 0;
 const points=(numerator+denominator-1n)/denominator;
 if(points>BigInt(Number.MAX_SAFE_INTEGER))throw Error('energy_cost_overflow');
 return Number(points);
}

type Comparison={oldPoints:number;newPoints:number};
const median=(values:number[])=>{const sorted=[...values].sort((a,b)=>a-b),i=Math.floor(sorted.length/2);return sorted.length%2?sorted[i]:(sorted[i-1]+sorted[i])/2;};
/** Unknown, free and incomplete historical records cannot establish a price baseline. */
export function compareTypicalCost(samples:readonly Comparison[]){
 const valid=samples.filter(s=>Number.isFinite(s.oldPoints)&&s.oldPoints>0&&Number.isFinite(s.newPoints)&&s.newPoints>=0);
 if(!valid.length)return null;
 const oldMedian=median(valid.map(s=>s.oldPoints)),newMedian=median(valid.map(s=>s.newPoints));
 const relativeChange=(newMedian-oldMedian)/oldMedian;
 return {samples:valid.length,oldMedian,newMedian,relativeChange,withinTolerance:Math.abs(relativeChange)<=.2};
}

export type UsagePolicy=Record<EnergyKind,UsageRates>;
export function parseUsagePolicy(value:unknown):UsagePolicy{
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==ENERGY_KINDS.length)throw Error('invalid_energy_usage_policy');
 const policy=value as Record<string,UsageRates>;
 for(const feature of ENERGY_KINDS){
  const rates=policy[feature];
  if(!rates||typeof rates!=='object'||Array.isArray(rates)||Object.keys(rates).length!==USAGE_DIMENSIONS.length)throw Error('invalid_energy_usage_policy');
  for(const dimension of USAGE_DIMENSIONS){
   const rate=rates[dimension];
   if(!rate||typeof rate!=='object'||Array.isArray(rate)||Object.keys(rate).sort().join(',')!=='points,units')throw Error('invalid_energy_usage_policy');
  }
  usagePoints(empty(),rates,true);
  if(!USAGE_DIMENSIONS.some(d=>rates[d].points>0))throw Error('invalid_energy_usage_policy');
 }
 return structuredClone(policy) as UsagePolicy;
}

/** Visible strings in structured results; audit IDs, scores and source metadata are not prose. */
export function resultText(value:unknown):string{
 if(typeof value==='string')return value;
 if(Array.isArray(value))return value.map(resultText).filter(Boolean).join('\n');
 if(!value||typeof value!=='object')return '';
 const keys=new Set(['title','text','reply','content','stem','options','answer','explanation','front','back','reason','feedback','steps','description','question','hint','summary','conclusion','label','body','message','detail','example','mnemonic','simpler','distractors','parts','correction']);
 return Object.entries(value).filter(([key])=>keys.has(key)).map(([,v])=>resultText(v)).filter(Boolean).join('\n');
}
