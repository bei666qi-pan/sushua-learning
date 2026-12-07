export type MatchCard={id:string;front:string;back:string;deckId:string;deckTitle:string};
export type MatchProgress={matched:string[];mistakes:string[]};
export type MatchRound=MatchProgress&{id:string;cards:MatchCard[];order:string[];seen:string[];deckId:string;recall?:boolean;revealed?:boolean};
export function eligibleMatchCards(cards:MatchCard[]){
 const short=cards.filter(c=>c.front.trim()&&c.back.trim()&&c.front.length<=120&&c.back.length<=300);
 const normalize=(s:string)=>s.normalize('NFKC').replace(/\s+/g,'').toLowerCase();
 const fronts=new Map<string,number>(),backs=new Map<string,number>();
 for(const c of short){fronts.set(normalize(c.front),(fronts.get(normalize(c.front))??0)+1);backs.set(normalize(c.back),(backs.get(normalize(c.back))??0)+1);}
 return short.filter(c=>fronts.get(normalize(c.front))===1&&backs.get(normalize(c.back))===1);
}
export function shuffle<T>(items:T[],random=Math.random){const result=[...items];for(let i=result.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[result[i],result[j]]=[result[j],result[i]];}return result;}
export function pickMatchCards(cards:MatchCard[],seen:string[],random=Math.random){const old=new Set(seen);return [...shuffle(cards.filter(c=>!old.has(c.id)),random),...shuffle(cards.filter(c=>old.has(c.id)),random)].slice(0,5);}
export function answerMatch(progress:MatchProgress,selected:string,answer:string):MatchProgress{if(progress.matched.includes(selected))return progress;return selected===answer?{...progress,matched:[...progress.matched,selected]}:{...progress,mistakes:[...new Set([...progress.mistakes,selected])]};}
export function restoreMatchRound(raw:string|null,cards:MatchCard[]):MatchRound|null{try{const r=JSON.parse(raw??'null') as MatchRound;if(!r||typeof r.id!=='string'||!Array.isArray(r.cards)||r.cards.length<1||r.cards.length>5||!Array.isArray(r.order)||!Array.isArray(r.seen)||!Array.isArray(r.matched)||!Array.isArray(r.mistakes))return null;const ids=r.cards.map(c=>c.id);if(new Set(ids).size!==ids.length||r.order.length!==ids.length||new Set(r.order).size!==ids.length||r.order.some(id=>!ids.includes(id))||[...r.matched,...r.mistakes].some(id=>!ids.includes(id))||r.cards.some(c=>!cards.some(now=>now.id===c.id&&now.front===c.front&&now.back===c.back)))return null;return r;}catch{return null;}}
