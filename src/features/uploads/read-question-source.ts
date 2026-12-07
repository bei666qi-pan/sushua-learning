/** Exhaust pagination: silently sampling the first page can lose an entire question bank. */
export async function readQuestionSource(version:string,fetcher:typeof fetch=fetch,signal?:AbortSignal):Promise<string>{
 const deadline=AbortSignal.timeout(60000);
 async function list(path:string):Promise<Record<string,unknown>[]>{
  const items:Record<string,unknown>[]=[];const seen=new Set<string>();let cursor='';
  do{
   if(seen.has(cursor)||seen.size>=100)throw Error('原文未能完整读取，请拆分文件或重试。');seen.add(cursor);
   const response=await fetcher(`${path}?limit=100${cursor?'&cursor='+encodeURIComponent(cursor):''}`,{cache:'no-store',signal:signal?AbortSignal.any([signal,deadline]):deadline});
   if(!response.ok)throw Error('原文读取失败，请重试。');const data=await response.json();
   if(!Array.isArray(data.data?.items))throw Error('原文读取结果不完整，请重试。');
   items.push(...data.data.items);cursor=data.meta?.next_cursor??'';
   if(typeof cursor!=='string')throw Error('原文读取结果不完整，请重试。');
  }while(cursor);return items;
 }
 const pages=await list(`/api/v1/document-versions/${encodeURIComponent(version)}/pages`);
 const parts:string[]=[];let length=0;
 for(const page of pages.sort((a,b)=>Number(a.page_number)-Number(b.page_number))){
  if(typeof page.id!=='string')throw Error('原文读取结果不完整，请重试。');
  const blocks=await list(`/api/v1/pages/${encodeURIComponent(page.id)}/blocks`);
  const text=blocks.sort((a,b)=>Number(a.reading_order)-Number(b.reading_order)).map(block=>typeof block.text==='string'?block.text:typeof block.markdown==='string'?block.markdown:'').join('\n');
  const part=`【第 ${page.page_number} 页】\n${text}`;length+=part.length;
  if(length>500000)throw Error('原文超过 50 万字，请拆分文件后识别原题。');
  parts.push(part);
 }
 if(!parts.length||!parts.join('').replace(/【第 .*? 页】|\s/g,''))throw Error('尚未读出可识别的文字，请核对原图或上传文字版本。');
 return parts.join('\n\n');
}
