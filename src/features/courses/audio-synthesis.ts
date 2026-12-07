import {prepareMediaUsage} from '@/features/energy/usage-server';
import {requireEnergyQuantity,currentUsageWork} from '@/features/energy/server';
import {createHash} from 'node:crypto';
export type AudioCheckpoint={key:string;durationMs:number|null;state?:'sent'|'received';usage?:unknown};
type Segment={text:string;speaker:'A'|'B'};
type Dependencies={
 live:()=>Promise<void>;
 read:(key:string)=>Promise<Buffer|undefined>;
 write:(key:string,audio:Buffer)=>Promise<void>;
 checkpoint:(items:AudioCheckpoint[],usage:unknown[])=>Promise<void>;
 synthesize:(text:string,speaker:'A'|'B')=>Promise<{audio:Buffer;durationMs:number|null;usage:unknown}>;
};
/** Persist each successful fragment before moving on; a retry never repeats saved speech. */
export async function synthesizeAudioSegments(input:{prefix:string;segments:Segment[];checkpoints:AudioCheckpoint[]},deps:Dependencies){
 await requireEnergyQuantity(input.segments.reduce((n,s)=>n+s.text.length,0));
 if(currentUsageWork())await prepareMediaUsage(currentUsageWork()!,Math.ceil(input.segments.reduce((n,s)=>n+s.text.length,0)*500));
 const checkpoints=[...input.checkpoints],parts:Buffer[]=[],durations:Array<number|null>=[],usage:unknown[]=[];
 for(const segment of input.segments){
  await deps.live();
  const key=`${input.prefix}/${createHash('sha256').update(segment.speaker+':'+segment.text).digest('hex')}.mp3`;
  let bytes=await deps.read(key);
  if(!bytes){
   if(checkpoints.find(c=>c.key===key)?.state==='sent')throw Error('tts_generation_uncertain');
   const pending={key,durationMs:null,state:'sent' as const},at=checkpoints.findIndex(c=>c.key===key);if(at<0)checkpoints.push(pending);else checkpoints[at]=pending;
   await deps.checkpoint([...checkpoints],usage);
   const generated=await deps.synthesize(segment.text,segment.speaker);
   const evidence={key,durationMs:generated.durationMs,state:'sent' as const,usage:generated.usage};checkpoints[checkpoints.findIndex(c=>c.key===key)]=evidence;await deps.checkpoint([...checkpoints],usage);
   await deps.write(key,generated.audio);await deps.live();
   bytes=generated.audio;usage.push(generated.usage);
   const checkpoint={key,durationMs:generated.durationMs,state:'received' as const,usage:generated.usage},index=checkpoints.findIndex(c=>c.key===key);
   if(index<0)checkpoints.push(checkpoint);else checkpoints[index]=checkpoint;
   await deps.checkpoint([...checkpoints],usage);
  }
  parts.push(bytes);durations.push(checkpoints.find(c=>c.key===key)?.durationMs??null);
 }
 await deps.live();
 return {audio:Buffer.concat(parts),durationMs:durations.every(d=>d!==null)?durations.reduce<number>((n,d)=>n+(d??0),0):null,usage:checkpoints.map(c=>c.usage??null),checkpoints};
}
