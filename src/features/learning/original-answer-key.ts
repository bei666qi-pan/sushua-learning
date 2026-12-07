type Entry={number:number;answer:string;explanation:string;rawText:string;section?:string;fragments?:string[]};
const numeral=(value:string)=>value.split('十').reduce((total,part,index,array)=>array.length===1?'一二三四五六七八九'.indexOf(part)+1:index===0?(part?'一二三四五六七八九'.indexOf(part)+1:1)*10:total+(part?'一二三四五六七八九'.indexOf(part)+1:0),0);
const maskMath=(text:string)=>text.replace(/(\${1,2})([\s\S]*?)\1/g,value=>' '.repeat(value.length));
/** Match printed keys by section and identity, including column-reordered keys.
 * Repeated identities are ambiguous; a missing/omitted solution is never guessed. */
export function originalAnswerKey(text:string):{body:string;entries:Entry[];brackets:Array<{number:number;answer:string;rawText:string}>}{
 const normalized=text.split(/([①-⑳])/).map((part,index)=>index%2?part:part.normalize('NFKC')).join('').replace(/(参考答案)(?=[一二三四五六七八九十]+[、.])/g,'\n$1\n');
 const header=[...normalized.matchAll(/^[^\n]{0,60}(?:参考答案(?:与解析)?|样卷答案|答案与解析|答案详解|Answer Key|Answers)\s*$/gmi)]
  .find(h=>[...normalized.slice(0,h.index).matchAll(/(?:^|\n|\b)\d{1,3}[.、)]\s*[^A-H\s\d]/gm)].length>0);
 const start=header?.index??0,tail=normalized.slice(start),scan=maskMath(tail);
 const objective=header?/(?<![\d.(])(\d(?:[ \t]*\d){0,2})\s*[、.)]\s*([A-H]{1,8}|对|错|正确|错误|√|×)(?=$|[\s.、])/gm:/^\s*(\d{1,3})\s*[、.)]\s*([A-H]{1,8}|对|错|正确|错误)\s*$/gm;
 let marks=[...tail.matchAll(objective)].map(m=>({index:m.index??0,end:(m.index??0)+m[0].length,number:Number(m[1].replace(/\s/g,'')),answer:m[2] as string|undefined}));
 if(!header){const first=marks.findIndex((m,i)=>marks[i+2]?.number===m.number+2&&marks[i+1].number===m.number+1);if(first<0)return {body:text,entries:[],brackets:[]};marks=marks.slice(first);}
 const sections=header?[...scan.matchAll(/([一二三四五六七八九十]+)[、.]/g)].map(m=>({section:m[1],index:m.index??0,end:(m.index??0)+m[0].length})):[];
 if(header)for(const m of scan.matchAll(/(?<![\d.(])(\d(?:[ \t]*\d){0,2})\s*[、.](?=[\s$A-Za-z(]|[\p{Script=Han}])/gu)){
  const index=m.index??0;if(marks.some(mark=>mark.index===index))continue;
  const section=sections.findLast(s=>s.index<index);
  if(!section&&marks.some(mark=>mark.answer!==undefined))continue;
  if(section&&new RegExp('(?<![一二三四五六七八九十])'+section.section+'[、.]\\s*(?:[（(]本题\\s*\\d+分|求|计算|证明|讨论)').test(normalized.slice(0,start)))continue;
  const end=index+m[0].length;
  if(!/^\s*(?:\$|\d|[-+−(]|[A-Za-z①-⑳\p{Script=Han}])/u.test(tail.slice(end)))continue;
  marks.push({index,end,number:Number(m[1].replace(/\s/g,'')),answer:undefined});
 }
 if(header)for(const m of tail.matchAll(/\$\.\s*(\d{1,3})[.、]/g)){const index=(m.index??0)+m[0].lastIndexOf(m[1]);if(!marks.some(mark=>mark.index===index))marks.push({index,end:(m.index??0)+m[0].length,number:Number(m[1]),answer:undefined});}
 marks.sort((a,b)=>a.index-b.index);
 const bracketMarks=header?[...tail.matchAll(/【\s*(\d{1,3})\s*】\s*/g)]:[];
 const brackets=bracketMarks.flatMap((mark,i)=>{
  const start=mark.index??0,end=Math.min(bracketMarks[i+1]?.index??tail.length,marks.find(m=>m.index>start)?.index??tail.length,sections.find(s=>s.index>start)?.index??tail.length);
  const answer=tail.slice(start+mark[0].length,end).trim();
  return answer?[{number:Number(mark[1]),answer,rawText:tail.slice(start,end).trim()}]:[];
 }).filter((entry,_,all)=>all.filter(other=>other.number===entry.number).length===1);
 if(!marks.length&&!brackets.length)return {body:text,entries:[],brackets:[]};
 const entries:Entry[]=marks.flatMap((mark,i)=>{
  const section=sections.findLast(s=>s.index<mark.index);
  const nextSection=sections.find(s=>s.index>mark.index)?.index??tail.length;
  const end=Math.min(marks[i+1]?.index??tail.length,nextSection);
  const remainder=tail.slice(mark.end,end).trim();
  const answer=mark.answer??remainder;
  if(!answer||/(?:^|[;；。\s])略[.。;；\s]*$/.test(answer))return [];
  const explanation=mark.answer&&!/^(?:[-－–—]*\s*\d+\s*[-－–—]*$|[.、]*$)/.test(remainder)?remainder:'';
  return [{number:mark.number,answer:({'√':'对','×':'错','正确':'对','错误':'错'} as Record<string,string>)[answer]??answer,explanation,rawText:tail.slice(mark.index,end).trim(),...(section?{section:section.section}:{})}];
 });
 // A Chinese-numbered main problem can contain several numbered subparts.
 for(const [i,section] of sections.entries()){
  const escaped=section.section;
  if(!new RegExp('(?<![一二三四五六七八九十])'+escaped+'[、.]\\s*(?:[（(]本题\\s*\\d+分|求|计算|证明|讨论)').test(normalized.slice(0,start)))continue;
  const end=sections[i+1]?.index??tail.length,answer=tail.slice(section.end,end).trim();
  if(!answer||/略/.test(answer))continue;
  entries.push({number:numeral(section.section),section:section.section,answer,rawText:tail.slice(section.index,end).trim(),explanation:''});
 }
 const ids=entries.map(e=>`${e.section??''}:${e.number}`);
 const uniqueEntries=entries.filter((entry,index)=>ids.filter(id=>id===ids[index]).length===1);
 const transcript=[...normalized.matchAll(/^[^\n]{0,60}(?:听力材料|听力原文|听力文本|Listening (?:Script|Transcript))\s*$/gmi)][0]?.index;
 return {body:normalized.slice(0,Math.min(transcript??Infinity,header?.index??start+(marks[0]?.index??0))),entries:uniqueEntries,brackets};
}
