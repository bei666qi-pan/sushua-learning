import type {StudyPosition} from '@/features/quiz/study-model';

export type LearningTarget={kind:'note'|'practice'|'review'|'audio'|'retest'|'plan';workspaceId:string;sessionId?:string;sectionId?:string;noteId?:string;rootNoteId?:string;attemptId?:string;questionVersionId?:string;documentVersionId?:string;classroomId?:string;deckId?:string;queue?:'due'|'new';retestId?:string;planId?:string;taskId?:string;audioId?:string};
export type LearningCursor={started?:boolean;position?:StudyPosition;round?:string[];questionId?:string;noteVersion?:number;block?:number;atEnd?:boolean;seconds?:number;mode?:'quiz'|'recall'};
export type LearningPreferences={difficulty?:1|3|5;questionMode?:'auto'|'objective'|'short_answer';noteDetail?:'adaptive'|'concise'|'standard'|'detailed';studyMode?:'quiz'|'recall'};
export type ContinuityEntry={key:string;target:LearningTarget;cursor:LearningCursor;status:'active'|'complete';deferredUntil:string|null;revision:number;updatedAt:string;mutationId?:string};
export type LearningAction={id:string;title:string;reason:string;href:string;cta:string;type:'note'|'practice'|'review'|'audio'|'retest'|'plan';priority:number;updatedAt:string;target?:LearningTarget};
export const validId=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
export function targetKey(t:LearningTarget){return [t.kind,t.workspaceId,t.attemptId??t.retestId??t.noteId??t.audioId??t.sessionId??t.deckId??t.questionVersionId??t.planId??t.documentVersionId??'all',t.kind==='review'?t.queue??'due':t.taskId??''].join(':');}
export function parseTarget(value:unknown):LearningTarget{
 const t=value as LearningTarget;
 if(!t||!['note','practice','review','audio','retest','plan'].includes(t.kind)||!validId(t.workspaceId))throw Error('invalid_request');
 const keys=['sessionId','sectionId','noteId','rootNoteId','attemptId','questionVersionId','documentVersionId','classroomId','deckId','retestId','planId','audioId'] as const;
 if(keys.some(k=>t[k]!==undefined&&!validId(t[k]))||t.queue!==undefined&&!['due','new'].includes(t.queue))throw Error('invalid_request');
 if(t.taskId!==undefined&&(typeof t.taskId!=='string'||t.taskId.length>200))throw Error('invalid_request');
 if(t.kind==='plan'&&(!t.planId||!t.taskId))throw Error('invalid_request');
 if(t.kind==='note'&&!t.noteId||t.kind==='practice'&&!t.attemptId&&!t.questionVersionId&&!t.documentVersionId||t.kind==='audio'&&!t.sessionId&&!t.audioId||t.kind==='retest'&&!t.retestId)throw Error('invalid_request');
 return {kind:t.kind,workspaceId:t.workspaceId,...Object.fromEntries(keys.filter(k=>t[k]!==undefined).map(k=>[k,t[k]])),...(t.queue?{queue:t.queue}:{}),...(t.taskId?{taskId:t.taskId}:{})};
}
export function parseCursor(value:unknown):LearningCursor{
 const c=(value??{}) as LearningCursor;
 if(!c||typeof c!=='object'||Array.isArray(c))throw Error('invalid_request');
 for(const k of ['noteVersion','block','seconds'] as const)if(c[k]!==undefined&&(!Number.isFinite(c[k])||c[k]!<0||c[k]!>86400000))throw Error('invalid_request');
 if(c.started!==undefined&&typeof c.started!=='boolean'||c.atEnd!==undefined&&typeof c.atEnd!=='boolean')throw Error('invalid_request');
 if(c.questionId!==undefined&&!validId(c.questionId)||c.mode!==undefined&&!['quiz','recall'].includes(c.mode))throw Error('invalid_request');
 if(c.round!==undefined&&(!Array.isArray(c.round)||c.round.length>2000||!c.round.every(validId)))throw Error('invalid_request');
 const p=c.position;
 if(p&&(!Number.isSafeInteger(p.index)||p.index<0||p.index>100000||typeof p.chapter!=='string'||p.chapter.length>500||typeof p.shuffle!=='boolean'||typeof p.wrongOnly!=='boolean'||!['quiz','memo','wrong','search'].includes(p.tab)||[p.order,p.wrongRound].some(a=>!Array.isArray(a)||a.length>10000||!a.every(validId))))throw Error('invalid_request');
 return {...(c.round?{round:c.round}:{}),...(p?{position:{index:p.index,chapter:p.chapter,shuffle:p.shuffle,order:p.order,wrongOnly:p.wrongOnly,wrongRound:p.wrongRound,tab:p.tab}}:{}),...Object.fromEntries(['started','questionId','noteVersion','block','atEnd','seconds','mode'].filter(k=>c[k as keyof LearningCursor]!==undefined).map(k=>[k,c[k as keyof LearningCursor]]))};
}
export function parsePreferences(value:unknown):LearningPreferences{
 const p=value as LearningPreferences;if(!p||typeof p!=='object'||Array.isArray(p)||p.difficulty!==undefined&&![1,3,5].includes(p.difficulty)||p.questionMode!==undefined&&!['auto','objective','short_answer'].includes(p.questionMode)||p.noteDetail!==undefined&&!['adaptive','concise','standard','detailed'].includes(p.noteDetail)||p.studyMode!==undefined&&!['quiz','recall'].includes(p.studyMode))throw Error('invalid_request');
 return Object.fromEntries(['difficulty','questionMode','noteDetail','studyMode'].filter(k=>p[k as keyof LearningPreferences]!==undefined).map(k=>[k,p[k as keyof LearningPreferences]]));
}
export function learningHref(t:LearningTarget){
 if(t.kind==='audio'&&t.audioId)return `/courses/${t.workspaceId}?tab=cards&mode=audio&audio=${t.audioId}${t.documentVersionId?'&document='+t.documentVersionId:''}`;
 if(t.kind==='plan')return `/courses/${t.workspaceId}?tab=plan&task=${encodeURIComponent(t.taskId!)}`;
 if(t.kind==='practice'){const p=new URLSearchParams();if(t.attemptId)p.set('attempt',t.attemptId);if(t.questionVersionId)p.set('version',t.questionVersionId);if(t.documentVersionId)p.set('document',t.documentVersionId);return `/practice/${t.workspaceId}?${p}`;}
 if(t.kind==='review')return `/reviews/${t.workspaceId}?${new URLSearchParams({queue:t.queue??'due',...(t.deckId?{deck_id:t.deckId}:{})})}`;
 const p=new URLSearchParams();if(t.noteId&&!t.sessionId){p.set('note',t.rootNoteId??t.noteId);if(t.rootNoteId)p.set('chapter',t.noteId);}if(t.sessionId)p.set('session',t.sessionId);if(t.sectionId)p.set('section',t.sectionId);if(t.kind==='audio')p.set('activity','audio');if(t.kind==='retest')p.set('retest',t.retestId!);
 return t.classroomId?`/classroom/${t.classroomId}?${p}`:`/courses/${t.workspaceId}?tab=notes&${p}`;
}
export function rankActions(actions:LearningAction[],entries:ContinuityEntry[],now=new Date()){
 const state=new Map(entries.map(e=>[e.key,e]));const seen=new Set<string>();
 const eligible=actions.filter(a=>{const key=a.target?targetKey(a.target):a.id,e=state.get(key);if(seen.has(key)||e?.deferredUntil&&new Date(e.deferredUntil)>now||e?.status==='complete'&&(a.priority===0||a.priority===5)||a.priority===0&&a.target?.kind==='note'&&e?.cursor.atEnd===true)return false;seen.add(key);return true;});
 const activeSources=new Set(eligible.filter(a=>a.priority===0&&a.target?.kind==='practice'&&a.target.documentVersionId).map(a=>a.target!.workspaceId+':'+a.target!.documentVersionId));
 return eligible.filter(a=>!(a.priority===5&&a.target?.kind==='practice'&&a.target.documentVersionId&&activeSources.has(a.target.workspaceId+':'+a.target.documentVersionId))).sort((a,b)=>a.priority-b.priority||Date.parse(b.updatedAt)-Date.parse(a.updatedAt)||a.id.localeCompare(b.id));
}
