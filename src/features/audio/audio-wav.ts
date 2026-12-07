/** Strict 16kHz mono PCM16 RIFF validation shared by conversion and transport. */
export function normalizedWavDuration(wav:Buffer,maximumDurationMs=3600000):number{
 const invalid=()=>new Error('asr_wav_invalid');
 if(wav.length<44||wav.length>120*1024*1024||wav.toString('ascii',0,4)!=='RIFF'||wav.toString('ascii',8,12)!=='WAVE'||wav.readUInt32LE(4)!==wav.length-8)throw invalid();
 let format=false,dataSize=0;
 for(let offset=12;offset+8<=wav.length;){
  const id=wav.toString('ascii',offset,offset+4),size=wav.readUInt32LE(offset+4),start=offset+8;
  if(start+size>wav.length)throw invalid();
  if(id==='fmt '){
   if(size<16||wav.readUInt16LE(start)!==1||wav.readUInt16LE(start+2)!==1||wav.readUInt32LE(start+4)!==16000||wav.readUInt16LE(start+14)!==16)throw invalid();format=true;
  }
  if(id==='data'){if(dataSize||size%2)throw invalid();dataSize=size;}
  offset=start+size+(size%2);
 }
 const duration=Math.ceil(dataSize/32);if(!format||duration<1||duration>maximumDurationMs)throw invalid();return duration;
}

/** Pad transport audio only; callers retain the original duration and samples. */
export function padNormalizedWav(wav:Buffer,minimumDurationMs:number):Buffer{
 if(normalizedWavDuration(wav)>=minimumDurationMs)return wav;
 if(!Number.isSafeInteger(minimumDurationMs)||minimumDurationMs<1||minimumDurationMs>60000)throw Error('asr_wav_invalid');
 for(let offset=12;offset+8<=wav.length;){
  const size=wav.readUInt32LE(offset+4);
  if(wav.toString('ascii',offset,offset+4)==='data'){
   const padding=minimumDurationMs*32-size;
   const result=Buffer.concat([wav.subarray(0,offset+8+size),Buffer.alloc(padding),wav.subarray(offset+8+size)]);
   result.writeUInt32LE(result.length-8,4);result.writeUInt32LE(minimumDurationMs*32,offset+4);return result;
  }
  offset+=8+size+size%2;
 }
 throw Error('asr_wav_invalid');
}
