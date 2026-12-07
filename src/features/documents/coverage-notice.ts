export function coverageNotice(coverage:{skippedPages:number;visualReviewPages?:number}){
 const notes:string[]=[];
 if(coverage.skippedPages>0)notes.push(`有 ${coverage.skippedPages} 页尚未完整识别，未识别的内容未用于生成，请查看原资料。`);
 if((coverage.visualReviewPages??0)>0)notes.push(`有 ${coverage.visualReviewPages} 页的图形或公式可能不完整，相关内容未用于生成，请查看原资料。`);
 return notes.join(' ')||'部分资料可能不完整，请查看原资料。';
}
