import type {Node as ProseMirrorNode} from '@tiptap/pm/model';

export type NoteHeading={position:number;title:string;depth:number;level:number};
export type NoteChapter={from:number;to:number;heading:NoteHeading};

/** Read existing heading nodes; navigation never changes the saved document. */
export function noteHeadings(doc:ProseMirrorNode,topLevel=false):NoteHeading[]{
 const headings:NoteHeading[]=[],levels:number[]=[];
 const read=(node:ProseMirrorNode,position:number)=>{
  if(node.type.name!=='heading')return;
  const title=node.textContent.trim();
  if(!title)return false;
  const level=Number(node.attrs.level);
  while(levels.length&&levels[levels.length-1]>=level)levels.pop();
  headings.push({position,title,depth:levels.length,level});
  levels.push(level);
  return false;
 };
 if(topLevel)doc.forEach(read);else doc.descendants(read);
 return headings;
}

export function noteChapters(doc:ProseMirrorNode):NoteChapter[]{
 const headings=noteHeadings(doc,true);
 // A single book title belongs to the first chapter, rather than making the whole book one page.
 if(!headings.length)return [];
 const first=headings[0],levels=new Map<number,number>();
 for(const heading of headings)levels.set(heading.level,(levels.get(heading.level)??0)+1);
 const childLevel=[...levels.keys()].filter(level=>level>first.level&&levels.get(level)!>1).sort((a,b)=>a-b)[0];
 const bookTitle=levels.get(first.level)===1&&childLevel!==undefined;
 const level=bookTitle?childLevel:first.level;
 const starts=headings.filter(heading=>heading.level<=level&&(!bookTitle||heading!==first));
 return starts.map((heading,index)=>({from:index===0?0:heading.position,to:starts[index+1]?.position??doc.content.size,heading}));
}
