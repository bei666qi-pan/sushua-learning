import type {PdfVisualPage} from '../documents/pdf-visuals';
import type {ParsedBlock} from '@/lib/parser';
import type {LearningSource} from './material-batches';
export type OriginalFigure={key:string;pageNumber:number;role:'question'|'material'};
const canonical=(text:string)=>text.normalize('NFKC').replace(/\s/g,'');
type Point={page:number;y:number;bottom:number};
const before=(a:Point,b:Point)=>a.page<b.page||a.page===b.page&&a.y<b.y;

/** Associate real source figures by physical question/material boundaries. A
 * figure that crosses an answer or another question boundary is not accepted. */
export function originalFigures(block:ParsedBlock,blocks:ParsedBlock[],pages:PdfVisualPage[],sourcePages:number[],reserved:ReadonlySet<string>=new Set()):OriginalFigure[]{
 const lines=pages.flatMap(page=>page.lines.map(line=>({...line,page:page.pageNumber})));const index=blocks.indexOf(block);
 function locate(candidate:ParsedBlock,after?:Point){
  const stem=canonical((candidate.sourceStem??candidate.question?.stem??'').split('\n').find(l=>l.trim())??'').slice(0,48);
  if(!stem)return undefined;
  const placeholder=candidate.number!==undefined&&stem===`第${candidate.number}题`;
  const matches=lines.filter(line=>(placeholder?new RegExp('^'+candidate.number+'[、.．)](?:\\s*$|\\s*[A-F](?:\\s|[.、:]))').test(line.text.normalize('NFKC').trim()):canonical(line.text).includes(stem)||(()=>{const content=canonical(line.text).replace(new RegExp('^(?:第)?'+candidate.number+'[、.．)题:：]*'),'');return content.length>=12&&stem.startsWith(content);})())&&(!after||before(after,{page:line.page,y:line.bbox[1],bottom:0})));
  const numbered=candidate.number===undefined?[]:matches.filter(line=>new RegExp('^(?:第)?'+candidate.number+'[、.．)题]').test(canonical(line.text)));
  const relevant=(numbered.length?numbered:matches).filter(line=>candidate!==block||!sourcePages.length||sourcePages.includes(line.page));
  const found=relevant[0];return found?{page:found.page,y:found.bbox[1],bottom:found.bbox[1]+found.bbox[3]}:undefined;
 }
 const start=locate(block);if(!start)return [];
 let end:Point={page:start.page,y:.96,bottom:.96};
 for(const next of blocks.slice(index+1)){if(!next.question)continue;const point=locate(next,start);if(point){
  const boundary=next.contextText||next.contextMissing?next.contextAnchor:next.question.chapter!==block.question?.chapter?next.question.chapter:undefined;
  const heading=boundary?lines.findLast(line=>canonical(line.text).includes(canonical(boundary))&&before(start,{page:line.page,y:line.bbox[1],bottom:0})&&before({page:line.page,y:line.bbox[1],bottom:0},point)):undefined;
  end=heading?{page:heading.page,y:heading.bbox[1],bottom:0}:point;break;
 }}
 const answer=lines.find(line=>/^\s*(?:参考|正确|标准)?答案\s*[:：]/.test(line.text)&&before(start,{page:line.page,y:line.bbox[1],bottom:0})&&before({page:line.page,y:line.bbox[1],bottom:0},end));
 if(answer)end={page:answer.page,y:answer.bbox[1]-.004,bottom:0};
 const select=(from:Point,to:Point,role:OriginalFigure['role'])=>pages.flatMap(page=>page.figures.filter(figure=>{
  if(reserved.has(figure.key)||figure.bbox[2]*figure.bbox[3]<.001)return false;
  const top={page:page.pageNumber,y:figure.bbox[1],bottom:0},bottom={page:page.pageNumber,y:figure.bbox[1]+figure.bbox[3],bottom:0};
  return (before(from,top)||from.page===top.page&&Math.abs(from.y-top.y)<.01)
   &&(before(bottom,to)||bottom.page===to.page&&Math.abs(bottom.y-to.y)<.006);
 }).map(figure=>({key:figure.key,pageNumber:page.pageNumber,role})));
 const result=select(start,end,'question');
 if(/\b(?:table|graph|diagram)\b|[图表]/i.test(block.question?.stem??'')&&!blocks.slice(0,index).some(previous=>locate(previous)?.page===start.page)){result.push(...select({page:start.page,y:.05,bottom:0},start,'material'));}
 const context=block.contextText||block.contextMissing?block.contextAnchor??block.contextText?.split('\n').find(l=>l.trim()):undefined;
 if(context){
  const anchors=lines.filter(line=>canonical(line.text).includes(canonical(context))&&before({page:line.page,y:line.bbox[1],bottom:0},start));
  const anchor=anchors.at(-1);
  if(anchor){
   const from={page:anchor.page,y:anchor.bbox[1]+anchor.bbox[3],bottom:0};
   const first=blocks.flatMap(candidate=>{const point=locate(candidate,from);return point?[point]:[];}).sort((a,b)=>a.page-b.page||a.y-b.y)[0]??start;
   const example=lines.find(line=>/^\s*(?:例如|例句|Example)\s*[:：]/i.test(line.text)&&before(from,{page:line.page,y:line.bbox[1],bottom:0})&&before({page:line.page,y:line.bbox[1],bottom:0},first));
   result.push(...select(from,example?{page:example.page,y:example.bbox[1],bottom:0}:first,'material'));
  }
 }
 return [...new Map(result.map(figure=>[figure.key,figure])).values()];
}

export function originalVisualPages(sources:readonly LearningSource[]):PdfVisualPage[]{
 const pages=new Map<number,PdfVisualPage>();
 for(const source of sources){
  const page=pages.get(source.pageNumber)??{pageNumber:source.pageNumber,lines:[],figures:[]};pages.set(source.pageNumber,page);
  if(source.blockType==='image'&&source.imageObjectKey)page.figures.push({key:source.imageObjectKey,bbox:source.bbox});
  else if(source.blockType!=='image'&&source.bbox[3]<.15)page.lines.push({text:source.sourceQuote,bbox:source.bbox});
 }
 return [...pages.values()];
}
