export type TeacherLearningUnit={noteId:string;title:string;courseTitle?:string;sessionId?:string;sectionId?:string;classroomId?:string;hasPractice:boolean};
export type TeacherSource={id:string;workspaceId:string;documentVersionId:string;title:string;page:number;text:string;citation:number;startMs?:number;classroomId?:string;learningUnit?:TeacherLearningUnit;recognizedFromImage?:boolean};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f\d]{8}-[a-f\d]{4}-[47][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(v);
function validLearningUnit(unit:TeacherLearningUnit){return unit&&uuid(unit.noteId)&&typeof unit.title==='string'&&unit.title.length>0&&unit.title.length<=500&&(unit.courseTitle===undefined||typeof unit.courseTitle==='string'&&unit.courseTitle.length<=500)&&typeof unit.hasPractice==='boolean'&&[unit.sessionId,unit.sectionId,unit.classroomId].every(id=>id===undefined||uuid(id))&&Boolean(unit.sessionId)===Boolean(unit.sectionId)&&(!unit.classroomId||unit.classroomId===unit.sessionId);}
export function parseTeacherSources(value:unknown):TeacherSource[]{
 if(!Array.isArray(value)||value.length>8)throw Error('回复来源异常，请重试。');
 return value.map(s=>{if(!s||!uuid(s.id)||!uuid(s.workspaceId)||!uuid(s.documentVersionId)||typeof s.title!=='string'||s.title.length>500||typeof s.text!=='string'||s.text.length>2400||!Number.isInteger(s.page)||s.page<1||!Number.isInteger(s.citation)||s.citation<1||s.citation>8||s.startMs!==undefined&&(!Number.isFinite(s.startMs)||s.startMs<0)||s.classroomId!==undefined&&!uuid(s.classroomId)||s.learningUnit!==undefined&&!validLearningUnit(s.learningUnit)||s.recognizedFromImage!==undefined&&typeof s.recognizedFromImage!=='boolean')throw Error('回复来源异常，请重试。');return s;});
}
export function teacherLearningUnits(sources:TeacherSource[]){
 const units=new Map<string,TeacherSource>();
 for(const source of sources)if(source.learningUnit){const key=source.workspaceId+':'+source.learningUnit.noteId,previous=units.get(key);if(!previous||!previous.learningUnit!.hasPractice&&source.learningUnit.hasPractice)units.set(key,source);}
 return [...units.values()];
}
export function teacherNoteHref(source:TeacherSource){
 const unit=source.learningUnit!;
 return unit.classroomId?`/classroom/${unit.classroomId}?section=${unit.sectionId}`:unit.sessionId?`/courses/${source.workspaceId}?tab=notes&session=${unit.sessionId}&section=${unit.sectionId}`:`/courses/${source.workspaceId}?tab=notes&note=${unit.noteId}`;
}
export const teacherPracticeHref=(source:TeacherSource)=>`/courses/${source.workspaceId}?tab=practice&document=${source.documentVersionId}`;
export function citedTeacherSources<T extends {citation:number}>(reply:string,sources:T[]){
 const ids=[...new Set([...reply.matchAll(/\[资料(\d+)\]/g)].map(m=>Number(m[1])))];
 if(ids.some(id=>!sources.some(s=>s.citation===id)))throw Error('teacher_provider_failed');
 return sources.filter(s=>ids.includes(s.citation));
}
