import type {NoteEditDraft} from './note-chapter-edit';
import type {CourseArtifact} from './model';

export type NoteSaveState='pending'|'saving'|'saved'|'failed';
export const noteSaveLabels:Record<NoteSaveState,string>={pending:'待保存',saving:'保存中…',saved:'已保存',failed:'保存失败'};
export type NoteEditBackup=NoteEditDraft&{id:string;savedAt:string;body:CourseArtifact['body']};

export function readNoteBackups(key:string):NoteEditBackup[]{
 const value=JSON.parse(localStorage.getItem(key+':backups')??'[]');
 if(!Array.isArray(value))throw Error('本机备份暂时无法读取，原记录仍保留。');
 return value;
}

/** A failed backup must leave the active draft intact. Never prune recovery copies here. */
export function preserveNoteDraft(key:string,draft:NoteEditDraft,body:CourseArtifact['body']):NoteEditBackup[]{
 const backups=readNoteBackups(key);
 if(backups.some(copy=>copy.version===draft.version&&JSON.stringify(copy.content)===JSON.stringify(draft.content)&&JSON.stringify(copy.presentation)===JSON.stringify(draft.presentation)))return backups;
 const next=[{...draft,body,id:crypto.randomUUID(),savedAt:new Date().toISOString()},...backups];
 localStorage.setItem(key+':backups',JSON.stringify(next));
 return next;
}

/** A recovered copy is an ordinary note, never another chapter or AI preview. */
export function recoveredNoteBody(draft:NoteEditDraft,body:CourseArtifact['body']):CourseArtifact['body']{
 return {content:draft.content,contentFormat:'tiptap-markdown-v1',presentation:draft.presentation??body.presentation,sources:body.sources??[],sourceVersionIds:body.sourceVersionIds??[]};
}
