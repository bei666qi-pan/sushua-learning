import {createHash} from 'node:crypto';

/** A closed section owns its sequences; timestamps alone do not identify its source. */
export type TranscriptOrganizationSection={id:string;sessionId:string;ordinal:number;startMs:number;endMs:number;sequences:number[]};
export type TranscriptOrganizationSlice={sequence:number;startMs:number;endMs:number;text:string;state:string};
export type TranscriptOrganizationSnapshot={kind?:'live';section:TranscriptOrganizationSection;slices:TranscriptOrganizationSlice[];fingerprint:string;inputTexts?:string[]};

export function liveTranscriptOrganizationSnapshot(sessionId:string,startMs:number,endMs:number,slices:TranscriptOrganizationSlice[]):TranscriptOrganizationSnapshot{
 const ordered=[...slices].sort((left,right)=>left.startMs-right.startMs);
 if(!ordered.length||ordered[0].startMs!==startMs||ordered.at(-1)!.endMs!==endMs)throw Error('sources_not_ready');
 const snapshot=transcriptOrganizationSnapshot({id:`live:${startMs}:${endMs}`,sessionId,ordinal:0,startMs,endMs,sequences:ordered.map(slice=>slice.sequence).sort((left,right)=>left-right)},ordered);
 const canonical={sessionId,startMs,endMs,slices:ordered.map(({startMs,endMs,text,state})=>({startMs,endMs,text,state}))};
 return {...snapshot,kind:'live',fingerprint:createHash('sha256').update(JSON.stringify(canonical)).digest('hex')};
}

export function transcriptOrganizationSnapshot(section:TranscriptOrganizationSection,slices:TranscriptOrganizationSlice[]):TranscriptOrganizationSnapshot{
 const sequences=section.sequences;
 if(!Number.isSafeInteger(section.ordinal)||section.ordinal<0||!Number.isSafeInteger(section.startMs)||!Number.isSafeInteger(section.endMs)||section.startMs<0||section.endMs<=section.startMs||!sequences.length||new Set(sequences).size!==sequences.length||sequences.some((n,i)=>!Number.isSafeInteger(n)||n<0||(i>0&&n<=sequences[i-1])))throw Error('sources_not_ready');
 const bySequence=new Map(slices.map(slice=>[slice.sequence,slice]));
 if(bySequence.size!==slices.length||slices.length!==sequences.length)throw Error('sources_not_ready');
 const ordered=sequences.map(sequence=>bySequence.get(sequence));
 if(ordered.some(slice=>!slice||slice.state!=='ready'||!Number.isSafeInteger(slice.startMs)||!Number.isSafeInteger(slice.endMs)||slice.startMs<0||slice.endMs<=slice.startMs||typeof slice.text!=='string'))throw Error('sources_not_ready');
 const complete=ordered as TranscriptOrganizationSlice[];
 if(!complete.some(slice=>slice.text.trim()))throw Error('sources_not_ready');
 const source={section:{id:section.id,sessionId:section.sessionId,ordinal:section.ordinal,startMs:section.startMs,endMs:section.endMs,sequences:[...sequences]},slices:complete.map(slice=>({sequence:slice.sequence,startMs:slice.startMs,endMs:slice.endMs,text:slice.text,state:slice.state}))};
 return {...source,fingerprint:createHash('sha256').update(JSON.stringify(source)).digest('hex')};
}

export function assertTranscriptOrganizationCurrent(snapshot:TranscriptOrganizationSnapshot,section:TranscriptOrganizationSection,slices:TranscriptOrganizationSlice[],expectedAppliedId:string|null,currentAppliedId:string|null){
 if(expectedAppliedId!==currentAppliedId)throw Error('version_conflict');
 let current:TranscriptOrganizationSnapshot;
 try{current=transcriptOrganizationSnapshot(section,slices);}catch{throw Error('version_conflict');}
 if(current.fingerprint!==snapshot.fingerprint)throw Error('version_conflict');
}
