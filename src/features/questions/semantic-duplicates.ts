import type {ModelProvider} from '../ai/model-provider';

export const SEMANTIC_DUPLICATE_SCHEMA={type:'object',additionalProperties:false,required:['pairs'],properties:{pairs:{type:'array',maxItems:24,items:{type:'object',additionalProperties:false,required:['candidate','reference','duplicate','sameGoal','sameReasoning'],properties:{candidate:{type:'integer'},reference:{type:'string'},duplicate:{type:'boolean'},sameGoal:{type:'boolean'},sameReasoning:{type:'boolean'}}}}}} as const;
export type HistoricalQuestion={stem:string;type:string;options?:unknown[];answer?:unknown[]};
type Pair={candidate:number;reference:string;duplicate:boolean;sameGoal:boolean;sameReasoning:boolean};
export function validSemanticDuplicateOutput(value:unknown):value is {pairs:Pair[]}{
 if(!record(value)||Object.keys(value).join(',')!=='pairs'||!Array.isArray(value.pairs)||value.pairs.length>24)return false;
 return value.pairs.every((p:unknown)=>record(p)&&Object.keys(p).sort().join(',')==='candidate,duplicate,reference,sameGoal,sameReasoning'&&Number.isSafeInteger(p.candidate)&&typeof p.reference==='string'&&typeof p.duplicate==='boolean'&&typeof p.sameGoal==='boolean'&&typeof p.sameReasoning==='boolean');
}
/** Semantic comparison is advisory: missing, uncertain or unavailable verdicts
 * keep candidates. Published questions are immutable and never removed here. */
export async function semanticDuplicateIndices(input:{model:ModelProvider;candidates:ReadonlyArray<{index:number;draft:unknown}>;previous:readonly HistoricalQuestion[];signal?:AbortSignal}):Promise<Set<number>>{
 const pairs:Array<{candidate:number;reference:string;question:unknown;other:unknown}>=[];
 const seenCandidates:Array<{index:number;draft:unknown}>=[];
 for(const item of input.candidates){
  if(!record(item.draft)||typeof item.draft.stem!=='string'||typeof item.draft.type!=='string')continue;
  const question=describe(item.draft),stem=item.draft.stem,type=item.draft.type;
  const potential=[...seenCandidates.flatMap(other=>record(other.draft)&&other.draft.type===type?[{reference:`candidate:${other.index}`,other:describe(other.draft),stem:String(other.draft.stem)}]:[]),
   ...input.previous.slice(-20).flatMap((other,index)=>other.type===type&&other.stem.trim()?[{reference:`previous:${index}`,other:describe(other),stem:other.stem}]:[])];
  // Cheap character overlap ranks candidates but never decides equivalence.
  potential.sort((a,b)=>overlap(stem,b.stem)-overlap(stem,a.stem));
  for(const other of potential.slice(0,4))if(pairs.length<24)pairs.push({candidate:item.index,reference:other.reference,question,other:other.other});
  seenCandidates.push(item);
 }
 if(!pairs.length)return new Set();
 input.signal?.throwIfAborted();
 try{
  const result=await input.model.generateObject<unknown>({schemaVersion:1,taskType:'question.validate',responseSchema:SEMANTIC_DUPLICATE_SCHEMA,input:{purpose:'semantic_duplicates',pairs}}, {signal:input.signal});
  input.signal?.throwIfAborted();
  if(!validSemanticDuplicateOutput(result.object)||result.object.pairs.length!==pairs.length)return new Set();
  const requested=new Set(pairs.map(p=>`${p.candidate}/${p.reference}`)),verdicts=new Map<string,Pair>();
  for(const verdict of result.object.pairs){const key=`${verdict.candidate}/${verdict.reference}`;if(!requested.has(key)||verdicts.has(key))return new Set();verdicts.set(key,verdict);}
  const removed=new Set<number>();
  for(const pair of pairs){const verdict=verdicts.get(`${pair.candidate}/${pair.reference}`)!;
   const prior=pair.reference.startsWith('candidate:')?Number(pair.reference.slice(10)):undefined;
   if(verdict.duplicate&&verdict.sameGoal&&verdict.sameReasoning&&(prior===undefined||!removed.has(prior)))removed.add(pair.candidate);
  }
  return removed;
 }catch{input.signal?.throwIfAborted();return new Set();}
}
function describe(value:Record<string,unknown>){return {type:value.type,stem:String(value.stem).slice(0,1000),...(Array.isArray(value.options)?{options:value.options.slice(0,8).map(option=>record(option)?{id:option.id,text:String(option.text??'').slice(0,500)}:option)}:{}),...(Array.isArray(value.answer)?{answer:value.answer.slice(0,8)}:{})};}
function overlap(a:string,b:string){const grams=(s:string)=>new Set(Array.from({length:Math.max(0,s.length-1)},(_,i)=>s.slice(i,i+2)));const x=grams(a.normalize('NFKC').toLowerCase()),y=grams(b.normalize('NFKC').toLowerCase());return x.size&&y.size?[...x].filter(g=>y.has(g)).length/(x.size+y.size):0;}
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value);}
