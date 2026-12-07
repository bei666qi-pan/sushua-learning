export type BankAttribution={name:string;url:string;note:string;originalUrl?:string};
/** Match only the publisher's trailing attribution contract; never strip teaching prose. */
export function splitBankExplanation(raw:string|undefined):{text:string|undefined;attribution?:BankAttribution}{
 if(raw===undefined)return {text:raw};
 const text=raw.replace(/\r\n/g,'\n').trim();
 const match=text.match(/(?:^|\n)来源：([^\n]+)\n(?:原始资料：(https:\/\/[^\s]+)\n)?来源与完整许可：(https:\/\/[^\s]+)\n(按原始文件整理格式，答案沿用来源。)$/);
 if(match){
  try{
   const url=new URL(match[3]);
   const original=match[2]?new URL(match[2]):undefined;
   if(url.protocol==='https:'&&!url.username&&!url.password&&(['/public-bank-sources','/open-question-banks'].some(path=>url.pathname===path||url.pathname.startsWith(path+'/'))))
    return {text:text.slice(0,match.index).trimEnd(),attribution:{name:match[1],url:url.href,note:match[4],...(original?.protocol==='https:'&&!original.username&&!original.password?{originalUrl:original.href}:{})}};
  }catch{/* Unknown attribution remains visible as original text. */}
 }
 return {text:raw};
}
