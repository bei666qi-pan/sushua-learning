import type {CourseArtifact,CourseJob} from './model';
import type {NoteRange} from './note-optimization';
export type NoteOptimizationTarget={noteId:string;version:number;range?:NoteRange};
export function sameNoteRange(value:unknown,range:NoteRange):boolean {
 return typeof value==='object'&&value!==null&&'from' in value&&'to' in value&&value.from===range.from&&value.to===range.to;
}
export type NoteOptimizationView={note:CourseArtifact;previews:CourseArtifact[];jobs:Array<CourseJob&{instruction:string;range?:NoteRange;parentCandidateId?:string}>};
export function appliedNoteVersion(candidate:CourseArtifact):number|undefined{
 if(candidate.body.previewState!=='applied')return;
 const version=candidate.body.appliedVersion??(typeof candidate.body.targetVersion==='number'?candidate.body.targetVersion+1:undefined);
 return typeof version==='number'&&Number.isSafeInteger(version)&&version>0?version:undefined;
}
export function notifyNoteUpdated(workspaceId:string,note:CourseArtifact){window.dispatchEvent(new CustomEvent('sushua:note-updated',{detail:{workspaceId,note}}));}
