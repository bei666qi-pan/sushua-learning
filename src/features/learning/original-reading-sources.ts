import type {LearningSource} from './material-batches';
import {hasQuestionIntent,parseText} from '../../lib/parser';

const canonical=(value:string)=>value.normalize('NFKC').replace(/[\s\p{P}]/gu,'');
/** Keep one reading stream. Older PDF imports appended a second full-page OCR
 * stream after the native block; its new diagram text must not become a new
 * question at the end of the page. The frozen evidence remains untouched. */
export function originalReadingSources(sources:readonly LearningSource[]):LearningSource[]{
 const pages=new Map<string,LearningSource[]>();
 for(const source of new Map(sources.map(s=>[s.blockId,s])).values()){
  const key=source.pageId;const page=pages.get(key)??[];page.push(source);pages.set(key,page);
 }
 return [...pages.values()].flatMap(page=>{
  const [first,...rest]=page;
  if(first?.blockType==='text'&&first.sourceQuote.split('\n').length>=4
   &&first.bbox.every((n,i)=>n===[0,0,1,1][i])&&rest.length){
   const native=canonical(first.sourceQuote);
   const repeated=new Set(rest.map(s=>canonical(s.sourceQuote)).filter(text=>text.length>=2&&native.includes(text)));
   const overlay=rest.some(s=>{
    const text=canonical(s.sourceQuote);
    const pieces=native.match(/.{20}/gu)??[];
    return pieces.length>=5&&text.length>=native.length*.8
      &&pieces.filter(piece=>text.includes(piece)).length/pieces.length>=.7;
   });
   if(repeated.size>=3&&[...repeated].join('').length>=12||overlay)return [first];
  }
  const text=canonical(page.filter(s=>s.blockType!=='image').map(s=>s.sourceQuote).join('\n'));
  return page.filter(s=>s.blockType!=='image'||!!s.imageObjectKey&&!text.includes(canonical(s.sourceQuote))
   &&parseText(s.sourceQuote).questions.some(q=>hasQuestionIntent(q.stem)));
 });
}
