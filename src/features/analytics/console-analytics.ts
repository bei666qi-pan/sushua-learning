export const ANALYTICS_EVENTS=['pageview','discovery_entry_chatgpt','discovery_entry_claude','discovery_entry_perplexity','discovery_entry_other','discovery_entry_unknown','starter_home_shown','starter_sample_opened','starter_sample_answered','starter_material_opened','core_task_started','continuation_shown','continuation_opened','continuation_changed','continuation_backtracked','continuation_learning_started','public_bank_started','public_bank_answered','public_bank_completed','upload_started','upload_accepted','learning_ready','answer_saved','recording_started','recording_saved','notes_ready','note_read','class_check_started','class_check_completed','retest_started','retest_completed'] as const;
export const ANALYTICS_SOURCES=['zhihu','campus_wall','direct','chatgpt','claude','perplexity','other','unknown'] as const;
export type AnalyticsSource=typeof ANALYTICS_SOURCES[number];
export function safeAnalyticsSource(value:unknown):AnalyticsSource{return ANALYTICS_SOURCES.includes(value as AnalyticsSource)?value as AnalyticsSource:'direct';}
export function safeTrackingEvent(value:unknown){
 if(!value||typeof value!=='object')return null;const e=value as Record<string,unknown>;
 if(!ANALYTICS_EVENTS.includes(e.name as typeof ANALYTICS_EVENTS[number])||typeof e.path!=='string')return null;
 let path:string;try{path=new URL(e.path,'https://local.invalid').pathname;}catch{return null;}
 let url:string;if(path==='/')url='/';else if(path==='/try')url='/try';else if(/^\/(home|classroom|courses|upload|explore|b|reviews|wrong-questions|workspace|workspaces|study|practice|library|learn|bank|quiz|flashcards|discover)(\/|$)/.test(path)){const first=path.split('/')[1];url='/'+first+(path.split('/').filter(Boolean).length>1?'/:id':'');}else return null;
 if(url==='/try'&&e.name!=='pageview'&&!String(e.name).startsWith('starter_'))return null;
 let referrer='';try{const ref=new URL(String(e.referrer??''));if(['http:','https:'].includes(ref.protocol))referrer=ref.origin;}catch{}
 return {name:e.name as string,url,referrer,source:safeAnalyticsSource(e.source)};
}
/** Bounded process cache with shared in-flight work, no background polling. */
export type ReportReadOptions={fresh?:boolean};
export function createReportCache(){
 const entries=new Map<string,{until:number;data:unknown}>(),pending=new Map<string,Promise<unknown>>();
 let generation=0,active=0;
 return {
  clear(){generation++;entries.clear();pending.clear();},
  async read<T>(key:string,load:()=>Promise<T>,ttl:number,options:ReportReadOptions={}):Promise<T>{
   const hit=entries.get(key);if(!options.fresh&&hit&&hit.until>Date.now())return hit.data as T;
   const running=pending.get(key);if(running)return running as Promise<T>;
   if(active>=4)throw Error('analytics_busy');
   const startedGeneration=generation;active++;
   let operation:Promise<T>;
   try{operation=load();}catch(error){active--;throw error;}
   const promise=operation.then(data=>{
    if(startedGeneration===generation){
     if(entries.size>=32)entries.delete(entries.keys().next().value!);
     entries.set(key,{data,until:Date.now()+ttl});
    }
    return data;
   }).finally(()=>{
    active--;
    if(pending.get(key)===promise)pending.delete(key);
   });
   pending.set(key,promise);return promise;
  },
 };
}
