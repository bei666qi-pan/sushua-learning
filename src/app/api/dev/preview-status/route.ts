import {performance} from 'node:perf_hooks';
import {Session} from 'node:inspector';
import {getHeapCodeStatistics} from 'node:v8';

export const runtime='nodejs';
export const dynamic='force-dynamic';

function localDevelopment(request:Request){
 const url=new URL(request.url),origin=request.headers.get('origin');
 return process.env.NODE_ENV==='development'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)&&(!origin||origin===url.origin);
}
function snapshot(){
 const memory=process.memoryUsage(),code=getHeapCodeStatistics();
 return Response.json({pid:process.pid,startedAt:performance.timeOrigin,sourceMapsEnabled:process.sourceMapsEnabled,bundler:process.env.TURBOPACK?'turbopack':'webpack',
  heapUsedBytes:memory.heapUsed,heapTotalBytes:memory.heapTotal,rssBytes:memory.rss,externalBytes:memory.external,arrayBufferBytes:memory.arrayBuffers,
  codeBytes:code.code_and_metadata_size,bytecodeBytes:code.bytecode_and_metadata_size,scriptSourceBytes:code.external_script_source_size,
 },{headers:{'cache-control':'no-store'}});
}

/** Local diagnostics only; never reads identities, learning data or model settings. */
export function GET(request:Request){return localDevelopment(request)?snapshot():new Response(null,{status:404});}

/** Explicit regression sampling only. Ordinary checks never force collection. */
export async function POST(request:Request){
 if(!localDevelopment(request)||request.headers.get('x-preview-memory-probe')!=='1')return new Response(null,{status:404});
 const session=new Session();
 try{
  session.connect();
  await new Promise<void>((resolve,reject)=>session.post('HeapProfiler.collectGarbage',error=>error?reject(error):resolve()));
  return snapshot();
 }finally{session.disconnect();}
}
