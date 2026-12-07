/** A printed listening script is source material, never a generated answer. */
export function originalTranscripts(text:string){
 const normalized=text.normalize('NFKC');
 const header=[...normalized.matchAll(/^[^\n]{0,60}(?:听力材料|听力原文|听力文本|Listening (?:Script|Transcript))\s*$/gmi)][0];
 if(!header)return [];
 const tail=normalized.slice((header.index??0)+header[0].length).split(/^[^\n]{0,60}(?:样卷答案|参考答案|Answer Key)\s*$/mi)[0];
 const marks=[...tail.matchAll(/^\s*(\d{1,3})[.、)]\s*(?=\S)/gm)];
 if(marks.length<3)return [];
 const entries=marks.map((mark,i)=>{
  const rawText=tail.slice(mark.index,marks[i+1]?.index??tail.length).trim();
  const body=rawText.slice(mark[0].trimStart().length).split(/^(?:第[一二三四五六七八九十]+部分|现在开始第|一共\s*\d+个题)/m)[0]
   .replace(/^\s*[-－–—]\s*\d+\s*[-－–—]\s*$/gm,'').trim();
  return {number:Number(mark[1]),rawText,body};
 });
 return entries.filter(entry=>entry.body&&entries.filter(other=>other.number===entry.number).length===1);
}
