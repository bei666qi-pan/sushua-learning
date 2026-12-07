import {noteMarkdownManager as manager} from './note-schema';
import type {JSONContent} from '@tiptap/core';
import {type CourseSource,type NoteNode} from './model';
import {visualRequestNode} from './note-visual-contract';
export function noteMarkdown(node:NoteNode):string{return manager.serialize(node);}

/** Transform prose through the shared Markdown tree; code and TeX are never citations. */
export function mapNoteProse(markdown:string,transform:(text:string)=>string){
 let changed=false;const document=manager.parse(markdown);
 function visit(node:JSONContent){
  if(node.type==='codeBlock'||node.marks?.some(mark=>mark.type==='code'))return;
  if(node.type==='text'&&node.text){const text=transform(node.text);changed ||= text!==node.text;node.text=text;}
  node.content?.forEach(visit);
 }
 visit(document);return changed?manager.serialize(document):markdown;
}
export function validateNoteCitations(markdown:string,count:number){
 const refs:number[]=[];
 mapNoteProse(markdown,text=>{for(const match of text.matchAll(/(?<!\w)\[(\d+)\]/g))refs.push(Number(match[1]));return text;});
 if(!refs.length||refs.some(n=>n<1||n>count))throw Error('source_citation_invalid');
}

/** Legacy generated notes store Markdown inside text nodes; all editor transitions use the same document. */
export function noteEditorContent(body:Record<string,unknown>):NoteNode {
 const content=withoutEmptyNoteText(body.content as NoteNode);
 if(!body.generationUsage||body.contentFormat)return content;
 const blocks=content.content??[];
 if(!blocks.every(block=>['paragraph','heading'].includes(block.type)&&(block.content??[]).every(child=>child.type==='sourceCitation'||child.type==='text'&&!child.marks?.length)))return content;
 const markdown=blocks.map(block=>(block.type==='heading'?'#'.repeat(Number(block.attrs?.level??1))+' ':'')+(block.content??[]).map(child=>child.type==='text'?child.text??'':manager.serialize(child)).join('')).join('\n\n');
 return markdownDocument(markdown,(body.sources??[]) as CourseSource[]);
}

/** Parse into reviewed editor nodes, then bind numeric references to authorized evidence. */
export function markdownDocument(markdown:string,sources:CourseSource[]=[],visualSourceOffset=0):NoteNode {
 return parseNoteMarkdown(markdown,sources,visualSourceOffset,false);
}

/** Generated notes may contain a valid visual request under a generic JSON fence. */
export function generatedMarkdownDocument(markdown:string,sources:CourseSource[]=[],visualSourceOffset=0):NoteNode {
 return parseNoteMarkdown(protectSourceNumericPowers(protectBareVisualRequests(markdown,sources,visualSourceOffset),sources),sources,visualSourceOffset,true);
}

/** Preserve source-proven powers with numeric exponents before Markdown reads ** as emphasis. */
export function protectSourceNumericPowers(markdown:string,sources:CourseSource[]){
 const powers=new Set(sources.flatMap(source=>[...source.text.matchAll(/(?<![\w.])(?:\d+(?:\.\d+)?|[A-Za-z_]\w*)\*\*[+-]?\d+(?![\w.])/g)].map(match=>match[0])));
 if(!powers.size)return markdown;
 const protect=(text:string)=>text.replace(/(?<![\w.])(?:\d+(?:\.\d+)?|[A-Za-z_]\w*)\*\*[+-]?\d+(?![\w.])/g,value=>powers.has(value)?value.replace('**','\\*\\*'):value);
 return mapOutsideNoteLiterals(markdown,protect);
}

/** Keep Markdown byte-for-byte apart from prose edits; code and equations are literal. */
function mapOutsideNoteLiterals(markdown:string,transform:(text:string)=>string){
 const literal=/(?:^ {0,8}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,8}\1[ \t]*(?:\n|$)|(`+)[\s\S]*?\2|\$\$[\s\S]*?\$\$|\$(?!\$)[^\n$]+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\])/gm;
 return manager.instance.lexer(markdown).map(token=>{
  if(token.type==='code')return token.raw;
  let output='',at=0;for(const match of token.raw.matchAll(literal)){output+=transform(token.raw.slice(at,match.index))+match[0];at=match.index+match[0].length;}return output+transform(token.raw.slice(at));
 }).join('');
}

export function shiftNoteProseCitations(markdown:string,offset:number){
 return mapOutsideNoteLiterals(markdown,text=>text.replace(/(?<!\w)\[(\d+)\]/g,(_match,n)=>`[${offset+Number(n)}]`));
}

function mislabelledVisual(text:string,sources:CourseSource[],offset=0){
 try{
  const value=JSON.parse(text) as {title?:unknown;description?:unknown;citations?:unknown};
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='citations,description,title')return;
  const visual=visualRequestNode(text,sources,offset);if(!visual)return;
  // Source code with the same fields is learning content, not an internal request.
  if([String(value.title),String(value.description),'citations'].every(term=>sources.some(source=>source.text.includes(term))))return;
  return {title:String(value.title),description:String(value.description),citations:value.citations as number[]};
 }catch{return;}
}

/** Protect a complete, unambiguous generated visual request before prose citations are rewritten. */
export function protectBareVisualRequests(markdown:string,sources:CourseSource[],offset=0){
 return manager.instance.lexer(markdown).map(token=>{
  if(token.type!=='paragraph')return token.raw;
  const match=token.raw.match(/^note-visual[ \t]*\r?\n(\{[\s\S]*\})[ \t]*((?:\r?\n)*)$/);
  if(!match||!mislabelledVisual(match[1],sources,offset))return token.raw;
  const fence='`'.repeat(Math.max(3,...[...match[1].matchAll(/`+/g)].map(value=>value[0].length+1)));
  return `${fence}json\n${match[1]}\n${fence}${match[2]??''}`;
 }).join('');
}

function parseNoteMarkdown(markdown:string,sources:CourseSource[],visualSourceOffset:number,recoverVisualJson:boolean):NoteNode {
 const document=manager.parse(markdown);
 function visit(node:JSONContent,inCode=false):JSONContent[]{
  if(node.type==='codeBlock'&&node.attrs?.language==='note-visual'){
   const visual=visualRequestNode((node.content??[]).map(n=>n.text??'').join(''),sources,visualSourceOffset);
   return visual?[visual]:[];
  }
  if(recoverVisualJson&&node.type==='codeBlock'&&node.attrs?.language==='json'){
   const value=mislabelledVisual((node.content??[]).map(n=>n.text??'').join(''),sources,visualSourceOffset);
   if(value)return [{type:'paragraph',content:[{type:'text',text:`${value.title}：${value.description}`},...value.citations.map(n=>({type:'sourceCitation',attrs:{id:sources[n-1+visualSourceOffset].id,label:String(n+visualSourceOffset),href:`/api/v1/blocks/${sources[n-1+visualSourceOffset].id}/source`}}))]}];
  }
  const code=inCode||node.type==='codeBlock'||node.marks?.some(mark=>mark.type==='code');
  if(code)return [{...node,...(node.content?{content:node.content.flatMap(child=>visit(child,true))}:{})}];
  if(node.type==='text'&&node.text){const href=node.marks?.find(m=>m.type==='link')?.attrs?.href;const linked=sources.findIndex(s=>href===`/api/v1/blocks/${s.id}/source`);if(linked>=0){const citation={type:'sourceCitation',attrs:{id:sources[linked].id,label:String(linked+1),href}};return /^\[?\d+\]?$/.test(node.text)?[citation]:[{...node,marks:node.marks?.filter(m=>m.type!=='link')},citation];}const out:JSONContent[]=[];let offset=0;for(const match of node.text.matchAll(/(?<!\w)\[(\d+)\]/g)){const source=sources[Number(match[1])-1];if(!source)continue;const start=match.index!;if(start>offset)out.push({...node,text:node.text.slice(offset,start)});out.push({type:'sourceCitation',attrs:{id:source.id,label:match[1],href:`/api/v1/blocks/${source.id}/source`}});offset=start+match[0].length;}if(offset<node.text.length)out.push({...node,text:node.text.slice(offset)});return out;}
  return [{...node,...(node.content?{content:node.content.flatMap(child=>visit(child))}:{})}];
 }
 return withoutEmptyNoteText(compactNoteCitations(visit(document)[0] as NoteNode));
}

/** ProseMirror rejects empty text nodes; preserve whitespace and all real content. */
export function withoutEmptyNoteText(node:NoteNode):NoteNode{
 if(!node?.content)return node;
 const content=node.content.filter(child=>child.type!=='text'||child.text!=='').map(withoutEmptyNoteText);
 return content.length===node.content.length&&content.every((child,index)=>child===node.content![index])?node:{...node,content};
}

/** Repeated references to one source can share a paragraph-end chip without losing evidence. */
export function compactNoteCitations(node:NoteNode):NoteNode {
 const content=node.content?.map(compactNoteCitations);if(!content)return {...node};
 const references=content.map((item,index)=>({item,index})).filter(ref=>ref.item.type==='sourceCitation');
 if(node.type!=='paragraph'||references.length<2||typeof references[0].item.attrs?.id!=='string'||!references[0].item.attrs.id||!references.every(ref=>ref.item.attrs?.id===references[0].item.attrs?.id))return {...node,content};
 const last=references.at(-1)!.index;const kept:NoteNode[]=[];
 for(let i=0;i<content.length;i++){
  const item=content[i];if(item.type==='sourceCitation'&&i!==last){const previous=kept.at(-1);if(previous?.type==='text'&&previous.text){kept[kept.length-1]={...previous,text:previous.text.trimEnd()};}continue;}kept.push(item);
 }
 return {...node,content:kept};
}

/** Legacy video sections number their prose globally; visual requests use the same numbering. */
export function shiftVisualCitations(markdown:string,offset:number,sources:CourseSource[]=[]){
 if(!offset)return markdown;
 const document=manager.parse(protectSourceNumericPowers(markdown,sources));
 function visit(node:JSONContent){
  if(node.type==='codeBlock'&&(node.attrs?.language==='note-visual'||node.attrs?.language==='json'&&!!mislabelledVisual((node.content??[]).map(n=>n.text??'').join(''),sources))){
   try{const value=JSON.parse((node.content??[]).map(n=>n.text??'').join(''));if(Array.isArray(value.citations)){value.citations=value.citations.map((n:number)=>n+offset);node.content=[{type:'text',text:JSON.stringify(value)}];}}catch{/* An invalid optional visual is omitted by markdownDocument. */}
  }else node.content?.forEach(visit);
 }
 visit(document);return manager.serialize(document);
}
