import {gzipSync,gunzipSync} from 'node:zlib';

// Wire format: https://console.volcengine.com/ark/region:cn-beijing/docs/82379/2516286
// Protocol implementation only; never log audio, decoded payloads or authentication headers.
export function asrInitialFrame(requestId:string):Buffer{
 return encode(1,1,Buffer.from(JSON.stringify({user:{uid:requestId},
  audio:{format:'wav',codec:'raw',rate:16000,bits:16,channel:1},
  request:{model_name:'bigmodel',enable_itn:true,enable_punc:true,enable_ddc:true,show_utterances:true,enable_nonstream:false},
 })));
}
export function asrAudioFrame(audio:Buffer,sequence:number,final:boolean):Buffer{
 if(!Number.isSafeInteger(sequence)||sequence<2||sequence>2147483647||!audio.length||audio.length>1024*1024)throw new Error('asr_audio_frame_invalid');
 return encode(2,final?-sequence:sequence,audio);
}
function encode(type:number,sequence:number,payload:Buffer){
 const zipped=gzipSync(payload),header=Buffer.alloc(12);
 header.set([0x11,(type<<4)|(sequence<0?3:1),0x11,0]);
 header.writeInt32BE(sequence,4);header.writeUInt32BE(zipped.length,8);
 return Buffer.concat([header,zipped]);
}
export type AsrFrame={final:boolean;sequence?:number;payload:Record<string,unknown>};
export function parseAsrFrame(frame:Buffer):AsrFrame{
 const invalid=()=>new Error('asr_protocol_invalid');
 if(frame.length<8||frame.length>4*1024*1024||frame[0]>>4!==1)throw invalid();
 const type=frame[1]>>4,flags=frame[1]&15,serialization=frame[2]>>4,compression=frame[2]&15;
 let offset=(frame[0]&15)*4;
 if(offset<4||offset>frame.length||![9,15].includes(type)||(flags&8)||![0,1].includes(compression))throw invalid();
 const read=()=>{if(offset+4>frame.length)throw invalid();const value=frame.readInt32BE(offset);offset+=4;return value;};
 const sequence=(flags&1)?read():undefined;
 if(flags&4)read(); // Optional event number, not a completion signal.
 const code=type===15?read():undefined;
 const size=read();if(size<0||offset+size!==frame.length)throw invalid();
 if(code!==undefined)throw new Error(`asr_provider_error:${code}`);
 if(serialization!==1)throw invalid();
 let payload:unknown;
 try{
  const data=compression===1?gunzipSync(frame.subarray(offset),{maxOutputLength:4*1024*1024}):frame.subarray(offset);
  payload=JSON.parse(data.toString('utf8'));
 }catch{throw invalid();}
 if(!payload||typeof payload!=='object'||Array.isArray(payload))throw invalid();
 return {final:!!(flags&2),...(sequence!==undefined?{sequence}:{}),payload:payload as Record<string,unknown>};
}
