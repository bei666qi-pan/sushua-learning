import {tokenize} from '@/features/courses/model';

/** Reciprocal rank fusion, as in pgvector's hybrid search example. The semantic
 * passage replaces the whole-block lexical excerpt without changing its ID. */
export function fuseSourceRanks<T extends {id:string}>(lexical:T[],semantic:T[]):T[]{
 const ranks=new Map<string,{source:T;score:number;order:number}>();
 for(const list of [lexical,semantic]){
  const seen=new Set<string>();
  for(const [i,source] of list.entries()){
   if(seen.has(source.id))continue;seen.add(source.id);
   const previous=ranks.get(source.id);
   ranks.set(source.id,{source,score:(previous?.score??0)+1/(60+i+1),order:previous?.order??ranks.size});
  }
 }
 return [...ranks.values()].sort((a,b)=>b.score-a.score||a.order-b.order).map(r=>r.source);
}
/** Word matching only touches the bounded semantic result, never the corpus. */
export function rankRetrievedSources<T extends {id:string;title:string;text:string}>(candidates:T[],question:string):T[]{
 const terms=tokenize(question).filter(t=>t.length>1).slice(0,24);
 const lexical=candidates.map((source,index)=>{
  const title=source.title.toLowerCase(),text=source.text.toLowerCase();
  return {source,index,score:terms.reduce((score,term)=>score+(title.includes(term)?3:0)+(text.includes(term)?2:0),0)};
 }).filter(s=>s.score>0).sort((a,b)=>b.score-a.score||a.index-b.index).map(s=>s.source);
 return fuseSourceRanks(lexical,candidates);
}
