import {tokenize} from '../courses/model';
import type {LearningSource} from './material-batches';
import type {ParsedBlock} from '@/lib/parser';
import type {PdfVisualPage} from '../documents/pdf-visuals';
import type {OriginalFigure} from './original-visuals';
const canonical=(text:string)=>text.normalize('NFKC').replace(/\s/g,'');
const terms=(text:string)=>[...new Set([...tokenize(text),...[...text.matchAll(/[\p{Script=Han}]{2,}/gu)].flatMap(match=>Array.from({length:match[0].length-1},(_,i)=>match[0].slice(i,i+2)))])].filter(word=>word.length>=2&&!/^\d+(?:[.,]\d+)*$/.test(word));
type Material={figure:OriginalFigure;source:LearningSource};
/** A PDF float can sit inside the preceding question. Reuse the retained
 * external OCR table as evidence; geometry alone cannot establish ownership. */
export function floatingOriginalMaterials(sources:readonly LearningSource[],blocks:ParsedBlock[],pages:PdfVisualPage[]){
 const tables=sources.flatMap(source=>[...source.sourceQuote.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/gi)].map(match=>({source:{...source,sourceQuote:match[0]},text:match[0].replace(/<[^>]*>/g,' '),rows:(match[0].match(/<tr\b/gi)??[]).length})))
  .filter((table,index,all)=>all.findIndex(other=>other.source.pageNumber===table.source.pageNumber&&canonical(other.text)===canonical(table.text))===index);
 const groups:Array<{anchor:string;blocks:ParsedBlock[]}>=[];
 for(const block of blocks){
  if(!block.question||!block.contextAnchor||!block.contextMissing)continue;
  const previous=groups.at(-1);
  if(previous?.anchor===block.contextAnchor&&blocks.indexOf(previous.blocks.at(-1)!)+1===blocks.indexOf(block))previous.blocks.push(block);
  else groups.push({anchor:block.contextAnchor,blocks:[block]});
 }
 const assignments=new Map<string,Material[]>();
 for(const group of groups){
  const first=canonical(group.blocks[0].sourceStem??group.blocks[0].question!.stem);
  const sourcePages=sources.filter(s=>canonical(s.sourceQuote).includes(first)).map(s=>s.pageNumber);
  if(!sourcePages.length)continue;
  const pageNumber=Math.min(...sourcePages),questions=group.blocks.map(block=>new Set(terms(block.question!.stem)));
  const candidates=tables.filter(table=>table.source.pageNumber>=pageNumber-1&&table.source.pageNumber<=pageNumber&&table.rows>=2).flatMap(table=>{
   const vocabulary=new Set(terms(table.text));
   const matches=questions.map(question=>[...question].filter(word=>vocabulary.has(word)));
   if(matches.some(words=>words.length<2)||new Set(matches.flat()).size<3)return [];
   const page=pages.find(page=>page.pageNumber===table.source.pageNumber);if(!page)return [];
   const heights=page.lines.map(line=>line.bbox[3]).sort((a,b)=>a-b),rowHeight=heights[Math.floor(heights.length/2)]??.01;
   const values=tokenize(table.text).filter(word=>word.length>=2),native=canonical(page.lines.map(line=>line.text).join(' '));
   const nativeCoverage=values.filter(value=>native.includes(canonical(value))).length/Math.max(1,values.length);
   const figures=page.figures.filter(figure=>figure.bbox[2]>.15&&figure.bbox[3]>=Math.min(.2,table.rows*rowHeight*.45));
   // Native tables need cell coordinates to identify their figure; an OCR-only
   // table can use the sole sufficiently large image. Ambiguity stays in review.
   const located=figures.filter(figure=>{
    const inside=canonical(page.lines.filter(line=>line.bbox[0]>=figure.bbox[0]-.01&&line.bbox[1]>=figure.bbox[1]-.01&&line.bbox[0]+line.bbox[2]<=figure.bbox[0]+figure.bbox[2]+.01&&line.bbox[1]+line.bbox[3]<=figure.bbox[1]+figure.bbox[3]+.01).map(line=>line.text).join(' '));
    return values.filter(value=>inside.includes(canonical(value))).length/Math.max(1,values.length)>.6;
   });
   const figure=located.length===1?located[0]:nativeCoverage<.45&&figures.length===1?figures[0]:undefined;
   return figure?[{figure:{key:figure.key,pageNumber:page.pageNumber,role:'material' as const},source:table.source}]:[];
  });
  if(candidates.length!==1)continue;
  for(const block of group.blocks)assignments.set(block.id,candidates);
 }
 return {assignments,reserved:new Set([...assignments.values()].flatMap(items=>items.map(item=>item.figure.key)))};
}
