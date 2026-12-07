import type {Node as ProseMirrorNode,Fragment} from '@tiptap/pm/model';
import {noteSchema} from './note-schema';
import type {NoteChapter} from './note-outline-model';
import type {NoteNode} from './model';

export type ChapterEditSession={
 from:number;to:number;title:string;before:Fragment;after:Fragment;document:ProseMirrorNode;content:NoteNode;
};

/** Freeze block boundaries for this edit; heading changes take effect after leaving it. */
export function beginChapterEdit(content:NoteNode,chapter:NoteChapter|null):ChapterEditSession{
 const document=noteSchema.nodeFromJSON(content),from=chapter?.from??0,to=chapter?.to??document.content.size;
 const boundaries=new Set([0,document.content.size]);document.forEach((_,position)=>boundaries.add(position));
 if(!boundaries.has(from)||!boundaries.has(to)||to<from)throw Error('章节位置已变化，请重新打开笔记。');
 const fragment=document.content.cut(from,to);
 return {from,to,title:chapter?.heading.title??'当前笔记',before:document.content.cut(0,from),after:document.content.cut(to),document,content:fragment.size?document.copy(fragment).toJSON() as NoteNode:{type:'doc',content:[{type:'paragraph'}]}};
}

export function mergeChapterEdit(session:ChapterEditSession,content:NoteNode):NoteNode{
 const edited=noteSchema.nodeFromJSON(content);
 return session.document.copy(session.before.append(edited.content).append(session.after)).toJSON() as NoteNode;
}

export type NoteEditDraft={content:NoteNode;version:number;presentation?:unknown;chapter?:{from:number;to:number;title:string}};
export function noteDraftKey(origin:string,learnerId:string,courseId:string,noteId:string){
 return `sushua.note.v3:${origin}:${learnerId}:${courseId}:${noteId}`;
}

export function draftChapter(content:NoteNode,scope:NonNullable<NoteEditDraft['chapter']>):NoteChapter{
 const doc=noteSchema.nodeFromJSON(content);
 if(scope.to>doc.content.size)throw Error('草稿章节位置无效，原草稿仍保留。');
 return {...scope,heading:{position:scope.from,title:scope.title,depth:0,level:1}};
}
