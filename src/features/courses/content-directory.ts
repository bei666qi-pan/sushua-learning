import {materialNotes,materialNotesHref,materialDurationLabel,materialStatusLabels,noteSourceVersions} from './materials-model';
import {isPublishedNote} from './notebook-model';
import type {CourseDetail,CourseMaterial} from './model';
import type {ContentStatus} from './content-row';

export function sortPinned<T extends {pinnedAt?:string|null}>(rows:T[]):T[]{
 return [...rows].sort((a,b)=>(b.pinnedAt??'').localeCompare(a.pinnedAt??''));
}

/** One directory entry per source. Generated notes are children of their real sources. */
export function courseContentDirectory(course:CourseDetail,archived=false){
 const materials:CourseMaterial[]=course.materials??course.documents.map(document=>({id:document.id,title:document.title,kind:'document',status:document.status,createdAt:document.createdAt,documentVersionId:document.versionId,durationMs:0,readySections:0}));
 const represented=new Set(materials.flatMap(item=>materialNotes(item,course.artifacts).map(note=>note.id)));
 const sources=materials.filter(item=>!!item.lessonArchived===archived).map(item=>{
  const notes=materialNotes(item,course.artifacts),lesson=!!item.sessionId||!!item.episodeId;
  const type=['bilibili','video'].includes(item.kind)?'视频课程':lesson?'音视频':'资料';
  const query=new URLSearchParams({tab:'materials',...(item.documentVersionId?{document:item.documentVersionId}:{}),...(notes.length?{view:'notes'}:{})});
  const href=lesson?materialNotesHref(course.id,item)??`/courses/${course.id}?tab=materials&${item.episodeId?`episode=${item.episodeId}`:`session=${item.sessionId}`}`:`/courses/${course.id}?${query}`;
  const readable=notes.length>0||item.readySections>0;
  const label=readable||['ready','parsed','complete','completed'].includes(item.status)?undefined:materialStatusLabels[item.status]??'等待整理';
  const status:ContentStatus|undefined=label?{label,tone:['failed','partial','cancelled'].includes(item.status)?'attention':'pending'}:undefined;
  return {id:item.id,title:item.title,kind:item.kind,href,typeLabel:type,meta:[item.durationMs?materialDurationLabel(item.durationMs):undefined,notes.length>1?`${notes.length} 篇笔记`:undefined].filter(Boolean).join(' · ')||undefined,status,source:item};
 });
 const notes=archived?[]:course.artifacts.filter(note=>isPublishedNote(note)&&note.body.noteRole!=='ai-check'&&!represented.has(note.id)).map(note=>({id:note.id,title:note.title,kind:'note',href:`/courses/${course.id}?tab=notes&note=${encodeURIComponent(note.id)}`,typeLabel:noteSourceVersions(note).length>1?'综合笔记':'独立笔记',meta:undefined,status:undefined,source:undefined}));
 return [...sources,...notes];
}
