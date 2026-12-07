import {exportCopy} from './export-copy';
import {interactiveVisualIds,noteVisualExportContent,noteVisualExportFallback} from './note-visual-export';
import type {NoteVisualDefinition} from './note-visual-contract';
import {noteMarkdown} from './note-content';
import {visualIds} from '@/features/visuals/model';
import {strToU8,zipSync} from 'fflate';
import {type NoteNode} from './model';
import {inkSvg} from './notebook-ink-model';
import {visibleStrokes,type AnnotationDocument} from '../annotations/model';
import type {NotebookCard} from './notebook-model';
import {noteExportContent,exportSourceLabel,type NoteExportSources} from './note-export-sources';
export function notebookMarkdown(title:string,content:NoteNode,options:NoteExportSources={},cards:NotebookCard[]=[],withImages=false) {
 content=noteExportContent(content,options.includeSources);
 const first=content.content?.[0];
 const titled=first?.type==='heading'&&Number(first.attrs?.level)===1&&(first.content??[]).map(node=>node.text??'').join('').trim()===title.trim();
 const sources=options.includeSources&&options.sources?.length?`\n\n## ${exportCopy(options.locale).sources}\n\n`+options.sources.map((source,i)=>`[${i+1}] ${exportSourceLabel(source,options.locale).replace(/[\\`*_[\]<>]/g,'\\$&')}`).join('\n\n'):'';
 return `${titled?'':`# ${title}\n\n`}${noteMarkdown(noteVisualExportContent(content))}${personalMarkdown(cards,withImages,options.locale)}${sources}`;
}
export function personalMarkdown(cards:NotebookCard[],withImages=false,locale='zh-CN') {
 if(!cards.length)return '';
 return `\n\n## ${exportCopy(locale).annotations}\n\n`+cards.map(c=>{
  const time=`${Math.floor(c.seconds/60)}:${Math.floor(c.seconds%60).toString().padStart(2,'0')}`;
  return `### ${c.kind==='ink'?exportCopy(locale).handwriting:exportCopy(locale).understanding} · ${time}\n\n${c.quote?c.quote.split('\n').map(s=>'> '+s).join('\n')+'\n\n':''}${c.kind==='text'?c.text:withImages?`![${exportCopy(locale).handwriting}](手写/${c.id}.svg)`:exportCopy(locale).originals}`;
 }).join('\n\n');
}
export function buildNotebookArchive(title:string,content:NoteNode,cards:NotebookCard[],ink:Record<string,AnnotationDocument>,presentation?:unknown,options:NoteExportSources={},images:Record<string,string>={},definitions:Record<string,NoteVisualDefinition>={}) {
 const files:Record<string,Uint8Array>={[`${exportCopy(options.locale).notes}.md`]:strToU8(`${notebookMarkdown(title,noteVisualExportFallback(content,images),options,cards,true)}\n`),[`${exportCopy(options.locale).notes}.json`]:strToU8(JSON.stringify({formatVersion:1,title,content:noteExportContent(content,options.includeSources),presentation,cards,ink,...(options.includeSources?{sources:options.sources??[]}:{})},null,2))};
 for(const card of cards.filter(c=>c.kind==='ink')){if(!ink[card.id])throw Error('手写原稿未能读取，请稍后重试。');files[`手写/${card.id}.svg`]=strToU8(inkSvg(visibleStrokes(ink[card.id])));}
 for(const id of [...visualIds(content),...interactiveVisualIds(content)]){
  const encoded=images[id];if(!encoded&&interactiveVisualIds(content).includes(id))continue;if(!encoded?.startsWith('data:image/png;base64,'))throw Error('图解未能读取，请稍后重试导出。');
  files[`图解/${id}.png`]=Uint8Array.from(atob(encoded.split(',')[1]),c=>c.charCodeAt(0));
 }
 for(const [id,definition] of Object.entries(definitions)){const {sourceIds,...rest}=definition;files[`图解/${id}.json`]=strToU8(JSON.stringify(options.includeSources?definition:rest,null,2));void sourceIds;}
 return zipSync(files,{level:6});
}
