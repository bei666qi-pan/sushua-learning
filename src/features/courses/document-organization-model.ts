import {nextNotePart,EMPTY_NOTE_CURSOR,type NoteSource} from './note-parts';
/** Keep non-prose source units intact and reuse the existing lossless text partitioner. */
export function documentOrganizationParts(sources:NoteSource[]){
 const parts:Array<{original:boolean;sources:NoteSource[]}>=[];let prose:NoteSource[]=[];
 const flush=()=>{let cursor={...EMPTY_NOTE_CURSOR};while(cursor.source<prose.length){const part=nextNotePart(prose,cursor,new Map());if(!part)throw Error('note_block_too_large');parts.push({original:false,sources:part.sources});cursor=part.cursor;}prose=[];};
 for(const source of sources){if(!source.text.length)continue;if(['table','formula','image','code','unknown'].includes(source.blockType??'')){flush();parts.push({original:true,sources:[source]});}else prose.push(source);}
 flush();if(!parts.some(p=>!p.original))throw Error('sources_not_ready');return parts;
}
