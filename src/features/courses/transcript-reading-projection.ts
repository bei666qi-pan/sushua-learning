import type {TranscriptRangeEdit} from './transcript-organization-contract';

/** Preserve raw gaps and partial successes while displaying each saved draft once. */
export function transcriptReadingProjection<T extends {startMs:number}>(lines:T[],ranges:TranscriptRangeEdit[]){
 const blocks:Array<{kind:'original';lines:T[]}|{kind:'organized';edit:TranscriptRangeEdit}>=[];
 const shown=new Set<string>();
 for(const line of lines){
  const edit=ranges.find(edit=>edit.current&&edit.state==='applied'&&edit.content&&line.startMs>=edit.startMs&&line.startMs<edit.endMs);
  if(edit){
   if(!shown.has(edit.id)){blocks.push({kind:'organized',edit});shown.add(edit.id);}
  }else{
   const previous=blocks.at(-1);
   if(previous?.kind==='original')previous.lines.push(line);
   else blocks.push({kind:'original',lines:[line]});
  }
 }
 return blocks;
}
