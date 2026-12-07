/** Preserve object identity and order of the published prefix, including already answered questions. */
export function appendPublishedQuestions<T extends {versionId:string;id?:string}>(current:T[],incoming:readonly T[],excludedQuestionIds:ReadonlySet<string>=new Set()):T[]{
 const seen=new Set(current.map(q=>q.versionId));const ids=new Set(current.flatMap(q=>q.id?[q.id]:[]));const fresh:T[]=[];
 for(const question of incoming)if((!question.id||!excludedQuestionIds.has(question.id))&&!seen.has(question.versionId)&&(!question.id||!ids.has(question.id))){seen.add(question.versionId);if(question.id)ids.add(question.id);fresh.push(question);}
 return fresh.length?[...current,...fresh]:current;
}

/** A saved attempt owns its frozen set; newest-round filtering is an entry action only. */
export function selectInitialRoundQuestions<T extends {versionId:string}>(questions:T[],roundIds:readonly string[],search:string):T[]{
 const params=new URLSearchParams(search);
 if(params.get('fresh')!=='1'||params.get('newOnly')!=='1')return questions;
 const selected=new Set(roundIds);return questions.filter(q=>selected.has(q.versionId));
}
