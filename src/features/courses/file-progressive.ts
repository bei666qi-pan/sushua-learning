import {withTranscriptPreview} from './transcript-preview';
import {currentUsageWork} from '@/features/energy/server';
import {billUsageEvents,usagePublication} from '@/features/energy/usage-server';
import {visibleCharacters} from '@/features/energy/usage-v2';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {createProgressiveStore} from './progressive-store';
import type {DocumentParseTarget} from '@/features/documents/document-parse';
import type {AudioTranscript} from '@/features/audio/audio-transcript';
/** Called only by the authorized worker after source scan/consent verification. */
export function progressiveFileSink(target:DocumentParseTarget,learnerId:string){
 const actor={workspaceId:target.workspaceId,learnerId};const store=createProgressiveStore(getPostgresServerRuntime());let initialized=false;
 const initialize=async()=>{if(initialized)return;try{await store.view(actor,target.documentVersionId);initialized=true;return;}catch(e){if(!(e instanceof Error)||e.message!=='not_found')throw e;}const settings=(await store.settings(actor)).settings;const {createCourseStore}=await import('./store');const detail=await createCourseStore(getPostgresServerRuntime()).detail(actor);const title=detail.documents.find(d=>d.versionId===target.documentVersionId)?.title??'音视频课程';await store.create(actor,{id:target.documentVersionId,title,kind:'file',settings,sourceDocumentId:target.documentVersionId},true);initialized=true;};
 return {
  async recognize<T>(offsetMs:number,recognize:(onText:(text:string,startMs:number,durationMs:number)=>Promise<void>)=>Promise<T>){await initialize();return withTranscriptPreview(actor,target.documentVersionId,publish=>recognize((text,startMs,durationMs)=>publish({sequence:Math.floor((offsetMs+startMs)/60000),startMs:offsetMs+startMs,endMs:offsetMs+startMs+durationMs,text})));},
  async chunk(transcript:AudioTranscript,offsetMs:number){await initialize();const usage=currentUsageWork();await usagePublication(usage,()=>store.append(actor,target.documentVersionId,[{sequence:Math.floor(offsetMs/60000),startMs:offsetMs,endMs:offsetMs+transcript.durationMs,text:transcript.text}],usage?async tx=>{if(!transcript.text.trim())return;await tx.query('SELECT energy_usage_audio_v2($1,$2,$3,$4)',[usage.requestId,target.documentVersionId,offsetMs,offsetMs+transcript.durationMs]);await billUsageEvents(usage,tx,[{id:'transcript:'+target.documentVersionId+':'+Math.floor(offsetMs/60000),dimension:'outputChars',quantity:visibleCharacters(transcript.text)}]);}:undefined));await store.closeSections(actor,target.documentVersionId);},
  async finish(durationMs:number){await initialize();await store.update(actor,target.documentVersionId,{action:'finish',durationMs});}
 };
}
