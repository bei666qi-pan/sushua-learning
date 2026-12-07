/** Break explanation at real sentence boundaries without rewriting or shortening it. */
export function visualCaptionParagraphs(text:string):string[]{
 const paragraphs:string[]=[];
 for(const block of text.split(/\n\s*\n/).map(value=>value.trim()).filter(Boolean)){
  let paragraph='';
  for(const {segment} of new Intl.Segmenter('zh',{granularity:'sentence'}).segment(block)){
   if(paragraph&&paragraph.length+segment.length>76){paragraphs.push(paragraph.trim());paragraph='';}
   paragraph+=segment;
  }
  if(paragraph.trim())paragraphs.push(paragraph.trim());
 }
 return paragraphs;
}
