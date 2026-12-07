import type {NoteNode} from './model';
import {noteVisualNodes,type NoteVisualDefinition} from './note-visual-contract';

/** Markdown reuses the existing image-node export while the backup retains the interactive definition. */
export function noteVisualExportContent(content:NoteNode):NoteNode{
 if(content.type==='noteVisual')return {type:'learningVisual',attrs:{id:content.attrs?.visualId,title:content.attrs?.title,caption:content.attrs?.description}};
 return {...content,...(content.content?{content:content.content.map(noteVisualExportContent)}:{})};
}
export function interactiveVisualIds(content:NoteNode){return [...new Set(noteVisualNodes(content).map(n=>String(n.attrs?.visualId??'')).filter(Boolean))];}
export type NoteVisualExportAssets={images:Record<string,string>;definitions:Record<string,NoteVisualDefinition>;missing:string[]};

export function noteVisualExportFallback(content:NoteNode,images:Record<string,string>):NoteNode{
 if(content.type==='noteVisual'&&!images[String(content.attrs?.visualId)])return {type:'paragraph',content:[{type:'text',text:String(content.attrs?.title??'图解')+'：'+String(content.attrs?.description??'')}]};
 return {...content,...(content.content?{content:content.content.map(node=>noteVisualExportFallback(node,images))}:{})};
}
