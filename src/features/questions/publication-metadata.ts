/** Recognize only self-contained publication notices. Unknown lines retain the
 * material so dates, institutions and licensing can still be taught as facts. */
export function publicationMetadataOnly(parts:readonly string[]):boolean {
 const lines=parts.flatMap(part=>part.split(/\r?\n/)).map(line=>line.trim()).filter(Boolean);
 if(!lines.length)return false;
 const course=(line:string)=>/^(?:\d{1,3}\.\d{2,4}[A-Za-z]?|[A-Z]{2,8}\s*\d{2,4}[A-Za-z]?)\s*[:：-]?\s+[^。！？?!]{1,100}$/i.test(line);
 const term=(line:string)=>/^(?:(?:spring|summer|fall|autumn|winter)\s*\d{4}|\d{4}\s*(?:spring|summer|fall|autumn|winter)|\d{4}\s*年\s*[春夏秋冬](?:季|季学期|学期)?)$/i.test(line);
 const notice=(line:string)=>/^(?:for|more) information about\b.*\b(?:cit(?:e|ing|ation)|terms of use|licen[sc]e)\b.*(?:visit|https?:\/\/)/i.test(line)
  ||/^(?:版权所有|版权声明|copyright|©)\s*(?:©\s*)?\d{4}\b[^。！？?!]{0,100}$/i.test(line)
  ||/^(?:引用|版权|许可|使用条款)(?:说明|信息|声明)?\s*[:：]\s*https?:\/\/\S+$/i.test(line);
 const link=(line:string)=>/^https?:\/\/\S+$/i.test(line);
 const publisher=(line:string)=>/^[\p{L}\p{N} .&'’-]{1,80}(?:University|College|Institute|Academy|OpenCourseWare|University Press)$/iu.test(line)
  ||/^[\p{Script=Han}A-Za-z0-9 .·]{1,60}(?:大学|学院|研究院|出版社)$/u.test(line);
 if(!lines.some(notice)&&!(lines.some(course)&&lines.some(term)))return false;
 return lines.every(line=>course(line)||term(line)||notice(line)||link(line)||publisher(line));
}
