/** A PDF text layer may repeat each glyph several times. A diverse alphabet
 * of repeated runs distinguishes this from separators, code and DNA sequences. */
export function hasDuplicatedGlyphs(text:string):boolean{
 const chars=text.replace(/\s/g,'');
 if(chars.length<40)return false;
 const runs=[...chars.matchAll(/([\p{L}\p{N}])\1{3,}/gu)];
 return runs.length>=8&&new Set(runs.map(run=>run[1])).size>=6&&runs.reduce((n,run)=>n+run[0].length,0)>chars.length*.5;
}
