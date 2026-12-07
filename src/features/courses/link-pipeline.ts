import {validateSegments,transcriptGroups,type TimedSegment} from './link-contract';import type {CourseSource} from './model';
export type LinkCheckpoint={metadata?:Record<string,unknown>;asrCalls?:Record<string,string>;segments?:TimedSegment[];chunks?:Record<string,TimedSegment[]>;documentVersionId?:string;sections?:Array<{markdown:string;usage:unknown}>};
export async function runLinkPipeline(initial:LinkCheckpoint,deps:{save(value:LinkCheckpoint,stage:string):Promise<void>;transcript():Promise<TimedSegment[]>;ingest(segments:TimedSegment[]):Promise<string>;sources(id:string):Promise<CourseSource[]>;note(sources:CourseSource[],offset:number):Promise<{reply:string;usage:unknown}>}){
 const state=structuredClone(initial);
 if(!state.segments){state.segments=validateSegments(await deps.transcript());await deps.save(state,'parsing');}
 if(!state.documentVersionId){state.documentVersionId=await deps.ingest(state.segments);await deps.save(state,'parsing');}
 const sources=await deps.sources(state.documentVersionId);if(!sources.length||sources.some(s=>s.startMs==null))throw Error('sources_not_ready');
 const groups=transcriptGroups(sources.map(s=>({startMs:s.startMs!,endMs:s.startMs!+1,text:s.text})));state.sections??=[];let offset=0;
 for(let i=0;i<groups.length;i++){const group=sources.slice(offset,offset+groups[i].length);if(!state.sections[i]){await deps.save(state,'notes');const result=await deps.note(group,offset);const refs=[...result.reply.matchAll(/\[(\d+)\]/g)].map(m=>Number(m[1]));if(!refs.length||refs.some(n=>n<=offset||n>offset+group.length))throw Error('source_citation_invalid');state.sections.push({markdown:result.reply,usage:result.usage});await deps.save(state,'notes');}offset+=group.length;}
 const markdown=state.sections.map((s,i)=>`## 第 ${i+1} 部分\n\n${s.markdown}`).join('\n\n');return {...state,markdown,sources,sections:state.sections,documentVersionId:state.documentVersionId};
}
