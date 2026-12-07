import {noteFundingSnapshot,reserveNoteOutput} from '@/features/energy/server';
import {nextNotePart,type NoteSource,type NoteCursor,type NotePart,type noteTopics} from './note-parts';
import {noteTargetCharacters,type NoteSettings} from './progressive-model';

export async function fundedNotePart(sources:readonly NoteSource[],cursor:NoteCursor,topics:ReturnType<typeof noteTopics>,settings:NoteSettings,processedChars:number,contextSources:readonly NoteSource[]=[],outputCharacters?:(part:NotePart)=>number){
 const funding=await noteFundingSnapshot();
 const outputFor=(part:NotePart)=>Math.min(24000,Math.max(512,outputCharacters?.(part)??noteTargetCharacters(settings,0,part.sources.map(s=>s.text).join('\n'),0,'document')*2+512));
 let minimum:ReturnType<typeof nextNotePart>;
 for(const size of [12000,8000,4000,2000,1000,500,256]){
  const part=nextNotePart(sources,cursor,topics,size);if(!part)continue;
  minimum=part;
  const output=outputFor(part);
  const quantity=Math.max(1,Math.ceil((processedChars+part.chars)/1000));
  const texts=[...part.sources,...contextSources].map(s=>s.text);
  if(funding.allows(texts,quantity,output))return {part,budget:await reserveNoteOutput(texts,quantity,output)};
 }
 if(!minimum)throw Error('note_block_too_large');
 const output=outputFor(minimum);
 return {part:minimum,budget:await reserveNoteOutput([...minimum.sources,...contextSources].map(s=>s.text),Math.max(1,Math.ceil((processedChars+minimum.chars)/1000)),output)};
}
