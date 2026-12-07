/** A reading projection only; the frozen source and its evidence remain intact. */
export function originalDisplayText(text:string){
 return text.replace(/!\[[^\]]*\]\([^)]*(?:\)|$)/g,'[图形或公式见原资料]');
}
