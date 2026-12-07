import {exportCopy} from './export-copy';
import type {CourseSource,NoteNode} from './model';

export type NoteExportSources={locale?:string;includeSources?:boolean;sources?:CourseSource[]};
/** Export choices never change the saved note or its provenance. */
export function noteExportContent(node:NoteNode,includeSources=false):NoteNode{
 return {...node,...(node.content?{content:node.content.filter(child=>includeSources||child.type!=='sourceCitation').map(child=>noteExportContent(child,includeSources))}:{})};
}
export function exportSourceLabel(source:CourseSource,locale='zh-CN'){
 return `${source.title}${source.page?` · ${exportCopy(locale).page(source.page)}`:''}${source.startMs!=null?` · ${Math.floor(source.startMs/60000)}:${String(Math.floor(source.startMs/1000)%60).padStart(2,'0')}`:''}`;
}
