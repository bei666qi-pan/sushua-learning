import type {Locale} from '@/i18n/locale';
import type {CourseSource} from './model';
export function audioOptions(input:Record<string,unknown>){if(typeof input.documentVersionId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.documentVersionId)||input.mode!==undefined&&!['single','dialogue'].includes(String(input.mode))||input.length!==undefined&&!['short','long'].includes(String(input.length)))throw Error('invalid_audio');return {documentVersionId:input.documentVersionId,mode:input.mode??'single',length:input.length??'short'};}
function distributedExcerpt(text:string,limit:number){
 if(text.length<=limit)return text;
 const separator='\n…\n',size=Math.floor((limit-separator.length*2)/3);
 return [text.slice(0,size),text.slice(Math.floor((text.length-size)/2),Math.floor((text.length-size)/2)+size),text.slice(-(limit-size*2-separator.length*2))].join(separator);
}
export function selectAudioSources(sources:CourseSource[],budget=24000){
 const nonempty=sources.filter(s=>s.text.trim());if(nonempty.reduce((n,s)=>n+s.text.length,0)<=budget)return nonempty.map(s=>({...s,text:distributedExcerpt(s.text,6000)}));if(nonempty.length===1)return [{...nonempty[0],text:distributedExcerpt(nonempty[0].text,Math.min(6000,budget))}];
 const count=Math.min(nonempty.length,Math.max(2,Math.floor(budget/1000))),each=Math.floor(budget/count);
 return Array.from({length:count},(_,i)=>nonempty[Math.round(i*(nonempty.length-1)/(count-1))]).map(s=>({...s,text:distributedExcerpt(s.text,each)}));
}

export function speechSegments(transcript:string){
 let speaker:'A'|'B'='A';return transcript.split(/\n+(?=[AB][：:])|\n\n+/).flatMap(part=>{const tag=part.match(/^([AB])[：:]/);if(tag)speaker=tag[1] as 'A'|'B';const text=part.replace(/^[AB][：:]\s*/,'').replace(/\[\d+\]/g,'').trim();return (text.match(/[\s\S]{1,1400}/g)??[]).map(text=>({text,speaker}));});
}

export function audioScriptInstruction(length:unknown,mode:unknown,sourceCharacters:number,locale: Locale = "zh-CN"){
 if(locale!=='zh-CN') {
  const words=Math.min(length==='long'?800:400,Math.max(30,Math.ceil(sourceCharacters/5)));
  return `Write a spoken summary in ${locale==='zh-Hant'?'Traditional Chinese':locale==='ja'?'Japanese':locale==='ko'?'Korean':locale==='es'?'Spanish':'English'}, using about ${words} ${locale==='ja'||locale==='zh-Hant'?'short phrases':'words'} at most. ${mode==='dialogue'?'Use two speakers, starting each paragraph with A: or B:.':'Use a single narrator.'} Return only the script. Cover key concepts, supported misconceptions and a brief recap. Cite important claims with source numbers such as [1]. Do not read page numbers aloud. Use only the supplied sources; do not invent examples, deductions or conditions. Keep short materials brief without padding or promising a fixed duration. Do not describe excerpts as a complete course.`;
 }
 const cap=Math.min(length==='long'?1600:800,Math.max(40,sourceCharacters));
 return `根据资料写中文口播，篇幅不超过 ${cap} 字。${mode==='dialogue'?'采用双人问答，每段以 A: 或 B: 开头':'采用单人讲解'}。只输出文稿，按核心概念、易错点、小结组织。重要结论紧跟资料编号如 [1]，不要朗读页码。仅依据提供内容，不增加资料外的例子、推论或条件；没有易错点依据时直接略过。短资料直接简短讲解，不重复内容凑时长；不要在开场承诺固定时长。不把节选称为完整课程。`;
}
