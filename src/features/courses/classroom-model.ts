import type {AudioSourceLanguage} from '@/features/audio/source-language';
import {COURSE_LIMITS,type NoteSettings} from './progressive-model';
import type {ClassMarker} from './live-notes';
import type {NotebookCard} from './notebook-model';

export type MaterialReference={workspaceId:string;documentVersionId:string};
export type ClassroomMaterial=MaterialReference&{title:string;status:string;error?:string|null};
export type RecordingPart={sequence:number;sha256:string;size:number};
export type RecordingSegment={sequence:number;mime:string};
export type RecordingManifest={durationMs:number;chunks:RecordingPart[];segments?:RecordingSegment[]};
export type ClassroomRecord={canOrganize?:boolean;canRecover?:boolean;lessonArchived?:boolean;lessonPinnedAt?:string|null;id:string;workspaceId:string;learnerId:string;courseId:string|null;courseTitle:string|null;title:string;state:string;durationMs:number;createdAt:string;summary:string[];marks?:ClassMarker[];audioDurationMs?:number;clockDurationMs?:number;uploadComplete?:boolean};
export type ClassroomDraft={captureIntent?:'recording'|'paused'|'finished';lastActiveAt?:string;audioSourceLanguage?:AudioSourceLanguage;id:string;ownerId:string;title:string;courseId:string|null;settings:NoteSettings;materials:MaterialReference[];marks:ClassMarker[];cards:NotebookCard[];mime:string;durationMs:number;createdAt:string;stopped:boolean;workspaceId?:string;notebookId:string;expectedParts?:number;liveUsed?:boolean;interrupted?:boolean;segments?:RecordingSegment[];nextLiveSequence?:number;finishSubmitted?:boolean};
export function recordingUploadParts(blob:Blob){
 const parts:Blob[]=[];for(let offset=0;offset<blob.size;offset+=5_000_000)parts.push(blob.slice(offset,offset+5_000_000,blob.type));return parts;
}

export function classroomTitle(title:string,now=new Date(),locale='zh-CN',timeZone='Asia/Shanghai'){
 if(title.trim())return title.trim().slice(0,100);
 if(locale!=='zh-CN'){
  const labels:Record<string,string>={'zh-Hant':'課堂',en:'Class',ja:'授業',ko:'수업',es:'Clase'};
  const date=new Intl.DateTimeFormat(locale,{timeZone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(now);
  return `${labels[locale]??labels.en} · ${date}`;
 }
 const parts=new Intl.DateTimeFormat('zh-CN',{timeZone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(now);
 const part=(name:string)=>parts.find(p=>p.type===name)?.value??'';
 return `课堂 · ${part('month')}月${part('day')}日 ${part('hour')}:${part('minute')}`;
}
export function timedClassMark(type:ClassMarker['type'],seconds:number,id:string):ClassMarker{
 return {id,type,seconds:Math.max(0,Math.min(COURSE_LIMITS.durationMs/1000,seconds)),text:type==='important'?'重点':'这里没听懂'};
}
export function validateRecordingManifest(value:unknown,saved:RecordingPart[],allowMissing=false):asserts value is RecordingManifest{
 const m=value as RecordingManifest;
 if(!m||!Number.isInteger(m.durationMs)||m.durationMs<=0||m.durationMs>COURSE_LIMITS.durationMs||!Array.isArray(m.chunks)||!m.chunks.length||m.chunks.length>COURSE_LIMITS.maxSequence+1||m.chunks.some((c,i)=>!c||c.sequence!==i||!Number.isInteger(c.size)||c.size<=0||!/^[a-f0-9]{64}$/.test(c.sha256)))throw Error('invalid_request');
 if(m.segments!==undefined&&(!Array.isArray(m.segments)||!m.segments.length||m.segments.length>m.chunks.length||m.segments.some((s,i)=>!s||!Number.isInteger(s.sequence)||s.sequence<0||s.sequence>=m.chunks.length||(i===0?s.sequence!==0:s.sequence<=m.segments![i-1].sequence)||typeof s.mime!=='string'||!/^audio\/(webm|mp4)(;.*)?$/.test(s.mime))))throw Error('invalid_request');
 if(m.chunks.reduce((total,c)=>total+c.size,0)>COURSE_LIMITS.recordingBytes)throw Error('invalid_request');
 if(saved.some(c=>!m.chunks[c.sequence]||m.chunks[c.sequence].sha256!==c.sha256||m.chunks[c.sequence].size!==c.size))throw Error('recording_incomplete');
 if(!allowMissing&&(saved.length!==m.chunks.length||saved.some((c,i)=>c.sequence!==i)))throw Error('recording_incomplete');
}
/** Each MediaRecorder instance owns a container; only its own chunks share bytes. */
export function recordingSegments<T extends {sequence:number}>(parts:T[],segments?:RecordingSegment[]){
 const starts=segments??[{sequence:0,mime:'audio/webm'}];
 return starts.map((segment,index)=>({...segment,parts:parts.filter(p=>p.sequence>=segment.sequence&&(index+1===starts.length||p.sequence<starts[index+1].sequence))})).filter(segment=>segment.parts.length);
}
export function canContinueRecording(draft:ClassroomDraft){return draft.captureIntent!=='finished'&&!draft.finishSubmitted&&(draft.captureIntent==='recording'||draft.captureIntent==='paused'||!draft.stopped||!!draft.interrupted)&&draft.durationMs<COURSE_LIMITS.durationMs;}
