import {LRUCache} from 'lru-cache';
import pLimit from 'p-limit';
import {access,mkdir,mkdtemp,readdir,rm,stat,utimes} from 'node:fs/promises';
import {join,resolve} from 'node:path';

const PREFIX=/^course-media\/([a-f0-9-]{36})\/([a-f0-9-]{36})\//;
const defaultRoot=()=>resolve('data/media-source-cache');
type Entry={directory:string;path:string;ready:Promise<void>;users:number;retired:boolean};

/** Only compressed, immutable source files. Authorization remains with the caller. */
export function createMediaSourceCache(options:{root:string;maxBytes:number;ttlMs:number}){
 const removals=new Set<Promise<void>>();
 const loadLimit=pLimit(1);
 let lastSweep=0;
 const sweep=async()=>{
  const now=Date.now();if(now-lastSweep<60000)return;lastSweep=now;
  const directories=async(path:string)=>readdir(path,{withFileTypes:true}).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return [];throw error;});
  for(const workspace of await directories(options.root)){
   if(!workspace.isDirectory()||!/^[-a-f0-9]{36}$/.test(workspace.name))continue;
   const workspacePath=join(options.root,workspace.name);
   for(const session of await directories(workspacePath)){
    if(!session.isDirectory()||!/^[-a-f0-9]{36}$/.test(session.name))continue;
    const parent=join(workspacePath,session.name);
    for(const source of await directories(parent))if(source.isDirectory()&&source.name.startsWith('source-')){
     const directory=join(parent,source.name),info=await stat(directory).catch(()=>undefined);
     if(info&&now-info.mtimeMs>Math.max(options.ttlMs*2,30*60000))await rm(directory,{recursive:true,force:true});
    }
   }
  }
 };
 const remove=(entry:Entry)=>{
  entry.retired=true;
  if(entry.users)return;
  const pending=entry.ready.catch(()=>{}).then(()=>entry.directory?rm(entry.directory,{recursive:true,force:true}):undefined);
  removals.add(pending);void pending.finally(()=>removals.delete(pending)).catch(()=>{});
  return pending;
 };
 const cache=new LRUCache<string,{entry:Entry}>({max:32,maxSize:options.maxBytes,ttl:options.ttlMs,ttlAutopurge:true,updateAgeOnGet:true,noDisposeOnSet:true,dispose:({entry})=>{void remove(entry);}});
 return {
  async use<T>(key:string,load:(path:string)=>Promise<void>,run:(path:string)=>Promise<T>):Promise<T>{
   const match=key.match(PREFIX);if(!match)throw Error('invalid_media_key');
   let entry=cache.get(key)?.entry;
   if(entry)entry.users++;
   else{
    entry={directory:'',path:'',ready:Promise.resolve(),users:1,retired:false};
    const current=entry;
    current.ready=loadLimit(async()=>{
     await sweep();
     const parent=join(options.root,match[1],match[2]);await mkdir(parent,{recursive:true,mode:0o700});
     current.directory=await mkdtemp(join(parent,'source-'));current.path=join(current.directory,'source');
     await load(current.path);
     const size=(await stat(current.path)).size;if(size<1||size>512*1024*1024)throw Error('source_size_exceeded');
     if(!current.retired)cache.set(key,{entry:current},{size});
    });
    // One bounded in-flight download, plus the size-bounded retained files.
    cache.set(key,{entry:current},{size:1});
   }
   try{
    try{await entry.ready;}catch(error){if(cache.peek(key)?.entry===entry)cache.delete(key);throw error;}
    try{await access(entry.path);}catch(error){
     if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
     if(cache.peek(key)?.entry===entry)cache.delete(key);
     return await this.use(key,load,run);
    }
    const now=new Date();await utimes(entry.directory,now,now);
    return await run(entry.path);
   }
   finally{if(--entry.users===0&&entry.retired)await remove(entry);}
  },
  async removePrefix(prefix:string){
   const match=prefix.match(/^course-media\/([a-f0-9-]{36})\/(?:([a-f0-9-]{36})\/)?$/);if(!match)throw Error('invalid_storage_prefix');
   for(const key of cache.keys())if(key.startsWith(prefix))cache.delete(key);
   await rm(join(options.root,match[1],...(match[2]?[match[2]]:[])),{recursive:true,force:true});
  },
  async close(){cache.clear();await Promise.all([...removals]);},
 };
}

export const mediaSourceCache=createMediaSourceCache({root:defaultRoot(),maxBytes:512*1024*1024,ttlMs:15*60*1000});

/** Shared data volume: cleanup also reaches caches belonging to other worker processes. */
export async function removeMediaSourceCache(prefix:string){await mediaSourceCache.removePrefix(prefix);}
