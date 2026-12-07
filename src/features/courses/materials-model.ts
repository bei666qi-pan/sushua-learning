import type {CourseArtifact,CourseJob,CourseMaterial} from './model';
import {isPublishedNote} from './notebook-model';

/** Source identity also lives in citations on older notes; titles never establish ownership. */
export function noteSourceVersions(note:CourseArtifact){
 const versions=Array.isArray(note.body.sourceVersionIds)?note.body.sourceVersionIds:[];
 const sources=Array.isArray(note.body.sources)?note.body.sources:[];
 return [...new Set([...versions,...sources.map(source=>source&&typeof source==='object'?source.documentVersionId:undefined)].filter((id):id is string=>typeof id==='string'&&!!id))];
}

export function materialNotes(item:Pick<CourseMaterial,'documentVersionId'|'noteId'|'sourceVersionIds'|'sessionId'>,artifacts:CourseArtifact[]){
 return artifacts.filter(note=>{
  if(!isPublishedNote(note)||note.body.noteRole==='ai-check')return false;
  if(note.id===item.noteId)return true;
  if(item.sessionId&&note.body.sessionId===item.sessionId)return true;
  const allowed=new Set([...(item.sourceVersionIds??[]),...(item.documentVersionId?[item.documentVersionId]:[])]);
  const versions=noteSourceVersions(note);
  return versions.length>0&&versions.every(version=>allowed.has(version));
 });
}

export function materialDurationLabel(ms:number){
 const seconds=Math.floor(ms/1000),minutes=Math.floor(seconds/60);
 return minutes?`${minutes}分${seconds%60?`${seconds%60}秒`:''}`:`${seconds}秒`;
}

export const materialStatusLabels:Record<string,string>={ready:'已就绪',uploading:'上传中',scan_pending:'安全检查中',parsing:'整理资料中',pending:'等待处理',processing:'整理资料中',parsed:'已就绪',failed:'整理未完成',partial:'部分内容可用',completed:'已完成',complete:'已完成',waiting:'等待整理',queued:'等待整理',subtitles:'读取字幕中',transcribing:'转写音频中',notes:'整理笔记中',active:'正在整理',finishing:'正在整理',cancelled:'已暂停'};

export function materialNotesHref(courseId:string,item:CourseMaterial){
 if(item.sessionId&&item.readySections>0)return `/courses/${courseId}?tab=notes&session=${item.sessionId}`;
 if(item.noteId)return `/courses/${courseId}?tab=notes&note=${item.noteId}${item.documentVersionId?`&document=${item.documentVersionId}`:""}`;
}

/** A completed source supersedes a failed processing attempt; keep audit history intact. */
export function courseJobsForDisplay(jobs:CourseJob[],materials:CourseMaterial[]=[]){
 const delivered=new Set(materials.filter(m=>m.episodeId&&m.status==='complete'&&(m.readySections>0||m.noteId)).map(m=>m.episodeId));
 return jobs.filter(j=>!['reading-directory','reading-alignment','document-organize'].includes(j.mode??'')&&!(j.kind==='link'&&j.state==='failed'&&delivered.has(j.episodeId??j.id)));
}
