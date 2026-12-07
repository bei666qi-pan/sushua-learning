import {noteSchema} from './note-schema';
import type {NoteNode} from './model';

export type SelectionRange={from:number;to:number};
const compact=(value:string)=>value.replace(/\s+/g,' ').trim();

/** Verify editor positions against the saved document before they can target an insertion. */
export function verifiedSelectionRange(content:unknown,quote:string,range:unknown):SelectionRange|undefined{
 if(!range||typeof range!=='object'||Array.isArray(range)||!quote.trim())return;
 const r=range as Record<string,unknown>;
 if(Object.keys(r).some(key=>key!=='from'&&key!=='to')||!Number.isSafeInteger(r.from)||!Number.isSafeInteger(r.to))return;
 const from=r.from as number,to=r.to as number;
 try{
  const doc=noteSchema.nodeFromJSON(content as NoteNode);doc.check();
  if(from<0||to<=from||to>doc.content.size)return;
  const selected=doc.textBetween(from,to,' ');
  // The assistant's quote is capped at 2,000 characters, so a longer range cannot
  // be proven against it. Keep that case preview-only instead of guessing.
  if(selected.length>2000)return;
  if(compact(selected)!==compact(quote))return;
  return {from,to};
 }catch{return;}
}
