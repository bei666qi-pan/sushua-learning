import {fetchDeepSeekPage} from './deepseek-web-fetch';
import {parseDriveShare} from '../uploads/cloud-drive-link';
import {lookup,Resolver} from 'node:dns/promises';import {request as httpRequest} from 'node:http';import {request as httpsRequest} from 'node:https';import {spawn} from 'node:child_process';import {resolve} from 'node:path';
import {privateAddress,validateSourceUrl} from './model';
type Address={address:string;family:number};
export async function coursePublicDns(host:string):Promise<Address[]>{
 const servers=process.env.COURSE_PUBLIC_DNS_SERVERS?.split(',').map(s=>s.trim()).filter(Boolean);if(!servers?.length)return lookup(host,{all:true,verbatim:true});
 const resolver=new Resolver({timeout:5000,tries:2});resolver.setServers(servers);return (await resolver.resolve4(host)).map(address=>({address,family:4}));
}
export async function resolvePublicUrl(value:string,dns:(host:string)=>Promise<Address[]>=coursePublicDns,maxUrlLength=2048){
 const url=validateSourceUrl(value,maxUrlLength,true);const addresses=await dns(url.hostname.replace(/^\[|\]$/g,''));if(!addresses.length||addresses.some(x=>privateAddress(x.address)))throw Error('invalid_source_url');return {url,address:addresses[0]};
}
export async function fetchPublicSource(value:string,maxBytes=5000000,signal?:AbortSignal,redirects=0):Promise<{bytes:Buffer;type:string;url:string}>{
 if(redirects>4)throw Error('source_redirects_exceeded');const {url,address}=await resolvePublicUrl(value,coursePublicDns,8192);
 const result=await new Promise<{bytes:Buffer;type:string;redirect?:string}>((accept,reject)=>{
 const req=(url.protocol==='https:'?httpsRequest:httpRequest)(url,{method:'GET',headers:{'user-agent':'Sushua/1.0','referer':'https://www.bilibili.com/','accept-encoding':'identity'},lookup:(_host,options,callback)=>{if(options.all)callback(null,[address] as never);else callback(null,address.address,address.family);},signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)},res=>{
 if([301,302,303,307,308].includes(res.statusCode??0)&&res.headers.location){res.resume();accept({bytes:Buffer.alloc(0),type:'',redirect:res.headers.location});return;}
 if((res.statusCode??500)>=400){res.resume();reject(Error('source_unavailable'));return;}
 if(Number(res.headers['content-length'])>maxBytes){res.destroy();reject(Error('source_size_exceeded'));return;}
 const parts:Buffer[]=[];let size=0;res.on('data',(b:Buffer)=>{size+=b.length;if(size>maxBytes){res.destroy();reject(Error('source_size_exceeded'));}else parts.push(b);});res.on('end',()=>accept({bytes:Buffer.concat(parts),type:res.headers['content-type']??''}));res.on('error',reject);
 });req.on('error',reject);req.end();
 });if(result.redirect)return fetchPublicSource(new URL(result.redirect,url).href,maxBytes,signal,redirects+1);return {...result,url:url.href};
}
export async function extract(mode:'video',input:Buffer|string,signal?:AbortSignal):Promise<Record<string,unknown>>{
 return new Promise((accept,reject)=>{const python=process.env.COURSE_EXTRACT_PYTHON??resolve('scripts/course/.venv/bin/python');const child=spawn(python,['-I',resolve('scripts/course/extract.py'),mode],{env:{NODE_ENV:'production',PATH:process.env.PATH,LANG:'en_US.UTF-8',...(process.env.COURSE_PUBLIC_DNS_SERVERS?{COURSE_PUBLIC_DNS_SERVERS:process.env.COURSE_PUBLIC_DNS_SERVERS}:{})},stdio:['pipe','pipe','pipe'],signal,timeout:120000,killSignal:'SIGKILL'});let output='',size=0,failed=false;child.stdout.on('data',(b:Buffer)=>{size+=b.length;if(size>5000000)child.kill('SIGKILL');else output+=b.toString();});child.stderr.resume();child.on('error',()=>{failed=true;});child.on('close',code=>{try{if(failed)throw Error('source_extractor_unavailable');if(code!==0)throw Error('source_unavailable');accept(JSON.parse(output));}catch(e){reject(e);}});child.stdin.on('error',()=>{});child.stdin.end(input);});
}
export async function readPublicLearningSource(value:string,signal?:AbortSignal){
 if(parseDriveShare(value))throw Error('drive_import_unavailable');
 const url=validateSourceUrl(value);const video=/(^|\.)(bilibili\.com|b23\.tv)$/.test(url.hostname);
 if(!video)return fetchDeepSeekPage(url.href,signal);
 const metadata=await extract('video',url.href,signal);const sub=metadata.subtitle as {url:string;ext:string}|undefined;
 if(sub){const result=await fetchPublicSource(sub.url,5000000,signal);let text=result.bytes.toString();if(sub.ext==='json3'){const data=JSON.parse(text);text=(data.events??[]).filter((e:{segs?:unknown})=>e.segs).map((e:{tStartMs:number;segs:{utf8:string}[]})=>`[${Math.floor(e.tStartMs/1000)}s] `+e.segs.map(s=>s.utf8).join('')).join('\n');}else if(sub.ext==='json'){const data=JSON.parse(text);text=(data.body??[]).map((e:{from:number;content:string})=>`[${e.from}s] ${e.content}`).join('\n');}else{text=text.replace(/^WEBVTT.*$/m,'').replace(/<[^>]+>/g,'');}return {title:String(metadata.title||url.hostname),text,url:url.href};}
 const audio=metadata.audio as {url:string;filesize?:number}|undefined;if(!audio?.url)throw Error('video_no_accessible_audio');if((audio.filesize??0)>20000000)throw Error('source_size_exceeded');const downloaded=await fetchPublicSource(audio.url,20000000,signal);return {title:String(metadata.title||url.hostname),audio:downloaded.bytes,url:url.href};
}

/** Stream media to a private temporary file, pinning every redirect's DNS destination. */
export async function downloadPublicMedia(value:string,path:string,signal:AbortSignal,redirects=0):Promise<void>{
 if(redirects>4)throw Error('source_redirects_exceeded');const {url,address}=await resolvePublicUrl(value,coursePublicDns,8192);
 const {createWriteStream}=await import('node:fs');const {pipeline}=await import('node:stream/promises');const {Transform}=await import('node:stream');
 const response=await new Promise<import('node:http').IncomingMessage>((accept,reject)=>{
  const req=(url.protocol==='https:'?httpsRequest:httpRequest)(url,{headers:{'user-agent':'Sushua/1.0','referer':'https://www.bilibili.com/','accept-encoding':'identity'},lookup:(_h,options,cb)=>{if(options.all)cb(null,[address] as never);else cb(null,address.address,address.family);},signal:AbortSignal.any([signal,AbortSignal.timeout(180000)])},res=>{clearTimeout(timer);accept(res);});
  const timer=setTimeout(()=>req.destroy(Error('source_response_timeout')),10000);timer.unref();
  req.on('error',error=>{clearTimeout(timer);reject(error);});req.end();
 });
 if([301,302,303,307,308].includes(response.statusCode??0)&&response.headers.location){response.resume();return downloadPublicMedia(new URL(response.headers.location,url).href,path,signal,redirects+1);}
 if(response.statusCode!==200){response.destroy();throw Error('source_unavailable');}
 const limit=512*1024*1024;if(Number(response.headers['content-length'])>limit){response.destroy();throw Error('source_size_exceeded');}let size=0;
 await pipeline(response,new Transform({transform(chunk:Buffer,_enc,cb){size+=chunk.length;cb(size>limit?Error('source_size_exceeded'):null,chunk);}}),createWriteStream(path,{flags:'wx',mode:0o600}),{signal});if(!size)throw Error('source_empty');
}
