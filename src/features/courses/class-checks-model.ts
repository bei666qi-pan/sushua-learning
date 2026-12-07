export type ClassCheckItemStatus='queued'|'preparing'|'ready'|'partial'|'unavailable'|'cancelled';
export type ClassCheckState='queued'|'running'|'complete'|'partial'|'cancelled';
export type ClassCheckItem={questionType?:'auto'|'single_choice'|'short_answer';sectionId:string;title:string;startMs:number;endMs:number;status:ClassCheckItemStatus;questionVersionId?:string;documentVersionId?:string;preparationId?:string;errorCode?:string};
export type ClassCheckRound={id:string;sessionId:string;state:ClassCheckState;selectedCount:number;readyCount:number;remainingCount:number;items:ClassCheckItem[]};
export type ClassCheckProgressSection={sectionId:string;sessionId:string;title:string;startMs:number;endMs:number;status:ClassCheckItemStatus|'unchecked'|'processing'|'failed';questionVersionId:string|null;latestCorrectness:string|null;answeredAt:Date|null;retestState?:'scheduled'|'preparing'|'ready';retestDueAt?:Date};
export type ClassCheckProgress={rounds:ClassCheckRound[];sections:ClassCheckProgressSection[];readySectionCount:number;remainingSectionCount:number};
export type ClassCheckSection={id:string;ordinal:number;startMs:number;endMs:number;title:string;documentVersionId:string|null;state:string;questionMarked:boolean;checked:boolean};
export function selectClassCheckSections<T extends ClassCheckSection>(sections:readonly T[]):T[]{
 return sections.filter(s=>s.state==='ready'&&!s.checked).sort((a,b)=>Number(b.questionMarked)-Number(a.questionMarked)||a.ordinal-b.ordinal||a.id.localeCompare(b.id)).slice(0,3);
}
export function classCheckState(items:readonly Pick<ClassCheckItem,'status'>[]):ClassCheckState{
 if(!items.length)return 'partial';
 if(items.some(i=>i.status==='queued'||i.status==='preparing'))return 'running';
 if(items.every(i=>i.status==='cancelled'))return 'cancelled';
 return items.every(i=>i.status==='ready')?'complete':'partial';
}
