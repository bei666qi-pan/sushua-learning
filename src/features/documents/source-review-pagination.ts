/** Read every cursor batch, preserving API order and navigation cancellation. */
export async function collectSourcePages<T>(read:(cursor?:string)=>Promise<{items:T[];nextCursor?:string}>,signal:AbortSignal):Promise<T[]>{
 const items:T[]=[];const seen=new Set<string>();let cursor:string|undefined;
 do{
  signal.throwIfAborted();
  const page=await read(cursor);
  signal.throwIfAborted();
  items.push(...page.items);cursor=page.nextCursor;
  if(cursor){if(seen.has(cursor))throw Error('source_pagination_invalid');seen.add(cursor);}
 }while(cursor);
 return items;
}
