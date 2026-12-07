export async function clearLearningCache(input:{learnerId:string;courseIds:string[];all:boolean;storage:Storage;sessionStorage?:Storage;indexedDB:IDBFactory}){
 if(!input.all&&!input.courseIds.length)return;
 const {learnerId,courseIds}=input;const ids=new Set(courseIds);
 for(const storage of [input.storage,input.sessionStorage].filter((s):s is Storage=>!!s)){
 const keys=Array.from({length:storage.length},(_,i)=>storage.key(i)).filter((k):k is string=>!!k);
 for(const key of keys){
  const courseLocal=key.startsWith('sushua.note.v2:')||key.startsWith('sushua.class:');
  if(key===`sushua:data-export:${learnerId}`){storage.removeItem(key);continue;}
  if(input.all&&(key.startsWith(`sushua:prog:v3:${encodeURIComponent(learnerId)}:`)||key===`sushua:mybanks:v2:${encodeURIComponent(learnerId)}`)){storage.removeItem(key);continue;}
  const owned=key.startsWith(`sushua:starter:${learnerId}:`)||key.startsWith(`sushua:continuity:${learnerId}:`)||key.startsWith(`sushua:practice-draft:${learnerId}:`)||key===`sushua.teacher-chat.v1:${learnerId}`||key.startsWith(`sushua.assistant-draft.v1:${learnerId}:`)||key.startsWith(`sushua.notebook:${learnerId}:`)||key.startsWith(`sushua:responses:v1:${learnerId}:`)||key.startsWith(`sushua.review-pending.v1:${learnerId}:`)||key.startsWith(`sushua.course-job:${learnerId}:`)||key.startsWith(`sushua.recording-start:${learnerId}:`);
  const matches=key.split(':').some(part=>ids.has(part));
  if(key===`sushua.teacher-chat.v1:${learnerId}`&&!input.all&&ids.size){try{const chat=JSON.parse(storage.getItem(key)??'null');if(chat?.messages?.some((m:{sources?:Array<{workspaceId:string}>})=>m.sources?.some(s=>ids.has(s.workspaceId))))storage.removeItem(key);}catch{storage.removeItem(key);}}
  if(courseLocal&&matches||owned&&(input.all||matches))storage.removeItem(key);
 }
 }
 async function prune(name:string,storeName:string,match:(key:string,value:Record<string,unknown>)=>boolean){
  await new Promise<void>((resolve,reject)=>{const request=input.indexedDB.open(name);let created=false;
   request.onupgradeneeded=()=>{created=true;request.transaction?.abort();};
   request.onerror=()=>created?resolve():reject(request.error);
   request.onsuccess=()=>{const db=request.result;if(!db.objectStoreNames.contains(storeName)){db.close();resolve();return;}
    const tx=db.transaction(storeName,'readwrite');const cursor=tx.objectStore(storeName).openCursor();cursor.onsuccess=()=>{const c=cursor.result;if(!c)return;if(match(String(c.key),c.value))c.delete();c.continue();};
    tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>{db.close();reject(tx.error);};tx.onabort=()=>{db.close();reject(tx.error);};
   };
  });
 }
 const classroomMatch=(_key:string,value:Record<string,unknown>)=>value.ownerId===learnerId&&(input.all||ids.has(String(value.courseId))||ids.has(String(value.workspaceId)));
 const classroomIds=new Set<string>();
 // Child pieces carry the owner and recording ID; resolve course placement from manifests.
 await prune('sushua-classroom-recordings-v1','drafts',(_key,value)=>{if(classroomMatch(_key,value))classroomIds.add(String(value.id));return false;});
 await prune('sushua-classroom-recordings-v1','drafts',classroomMatch);
 for(const store of ['chunks','photos'])await prune('sushua-classroom-recordings-v1',store,(_key,value)=>value.ownerId===learnerId&&(input.all||classroomIds.has(String(value.recordingId))));
 await prune('sushua-course-slices-v1','slices',(_key,value)=>ids.has(String(value.courseId)));
 await prune('sushua-recordings-v2','recordings',key=>ids.has(key));
 await prune('sushua-annotations','records',key=>key.startsWith(learnerId+':')&&(input.all||courseIds.some(id=>(key.startsWith(`${learnerId}:workspace:${id}:`)||key.startsWith(`${learnerId}:notebook:${id}:`)))));
}
