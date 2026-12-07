import {Node,Extension,getSchema,type Extensions} from '@tiptap/core';
import {Plugin} from '@tiptap/pm/state';
import {Decoration,DecorationSet} from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
import {TableKit} from '@tiptap/extension-table';
import Highlight from '@tiptap/extension-highlight';
import Mathematics from '@tiptap/extension-mathematics';
import {MarkdownManager} from '@tiptap/markdown';
import markedCjkFriendly from 'marked-cjk-friendly';
import {LearningVisualNode} from '@/features/visuals/note-node';

export const NoteVisualNode=Node.create({
 name:'noteVisual',group:'block',atom:true,selectable:true,
 addAttributes(){return {title:{default:''},description:{default:''},sourceIds:{default:[]},citations:{default:[]},visualId:{default:''},workspaceId:{default:''}};},
 parseHTML(){return [{tag:'figure[data-note-visual]'}];},
 renderHTML({node}){return ['figure',{'data-note-visual':node.attrs.visualId,class:'note-visual-placeholder'},['figcaption',String(node.attrs.title)],['p',String(node.attrs.description)]];},
 renderMarkdown(node){return '```note-visual\n'+JSON.stringify({title:node.attrs?.title,description:node.attrs?.description,citations:node.attrs?.citations,visualId:node.attrs?.visualId,workspaceId:node.attrs?.workspaceId})+'\n```';},
});

export const CitationNode=Node.create({
 name:'sourceCitation',group:'inline',inline:true,atom:true,
 addAttributes(){return {id:{default:''},label:{default:''},href:{default:''}};},
 parseHTML(){return [{tag:'button[data-source-id]'}];},
 renderHTML({node}){return ['button',{'data-source-id':String(node.attrs.id),type:'button',class:'v2-inline-citation',contenteditable:'false','aria-label':'查看来源 '+String(node.attrs.label)},'['+String(node.attrs.label)+']'];},
 renderMarkdown(node){return `[${String(node.attrs?.label??'来源')}](${String(node.attrs?.href??'')})`;},
});
const CitationSpacing=Extension.create({name:'citationSpacing',addProseMirrorPlugins(){return [new Plugin({props:{decorations(state){
 const spaces:Decoration[]=[];
 state.doc.descendants((node,pos)=>{
  if(node.type.name!=='sourceCitation')return;
  const before=state.doc.resolve(pos).nodeBefore,after=state.doc.resolve(pos+node.nodeSize).nodeAfter;
  const right=after?.isText?after.text??'':'';
  if(!after||after.type.name==='sourceCitation'||/^\s*(?:[，。；：！？、）】》,.;:!?)]|$)/.test(right)){
   const leftSpace=before?.isText?before.text?.match(/\s+$/)?.[0].length??0:0,rightSpace=right.match(/^\s+/)?.[0].length??0;
   if(leftSpace)spaces.push(Decoration.inline(pos-leftSpace,pos,{class:'note-citation-space'}));
   if(rightSpace)spaces.push(Decoration.inline(pos+node.nodeSize,pos+node.nodeSize+rightSpace,{class:'note-citation-space'}));
  }
 });return DecorationSet.create(state.doc,spaces);
}}})];}});
export const noteExtensions=():Extensions=>[StarterKit,TableKit,CitationNode,CitationSpacing,LearningVisualNode,NoteVisualNode,Highlight,Mathematics.configure({katexOptions:{trust:false,strict:'ignore',throwOnError:false,maxExpand:1000}})];
export const noteSchema=getSchema(noteExtensions());
export const noteMarkdownManager=new MarkdownManager({extensions:noteExtensions()});
noteMarkdownManager.instance.use(markedCjkFriendly());
// Accept the other standard TeX delimiters before Markdown consumes their escapes.
// Marked keeps fenced/inline code outside these tokenizers; Tiptap owns rendering.
noteMarkdownManager.instance.use({extensions:[{
 name:'inlineMath',level:'inline',start:src=>{const at=[src.indexOf('\\('),src.indexOf('\\[')].filter(n=>n>=0);return at.length?Math.min(...at):undefined;},
 tokenizer(src){const match=src.match(/^\\\(([^\n]+?)\\\)/)??src.match(/^\\\[([^\n]+?)\\\]/);if(match&&!/^\d+(?:\s*[-–—,，、;；]\s*\d+)*$/.test(match[1].trim()))return {type:'inlineMath',raw:match[0],latex:match[1].trim()};},
},{
 name:'blockMath',level:'block',start:src=>src.search(/\\\[[\t ]*\n/),
 tokenizer(src){const match=src.match(/^\\\[[\t ]*\n([\s\S]+?)\\\]/);if(match)return {type:'blockMath',raw:match[0],latex:match[1].trim()};},
}]});
// Keep HTML inert at the tokenizer boundary, without changing literal code or TeX.
noteMarkdownManager.instance.use({tokenizer:{html(){return undefined;}}});
