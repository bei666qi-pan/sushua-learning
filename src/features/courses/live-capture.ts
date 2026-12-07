export async function postLiveSlice(courseId: string, sessionId: string, wav: Uint8Array, sequence: number, fetcher: typeof fetch = fetch) {
  const response = await fetcher(`/api/v1/workspaces/${courseId}/course/live-transcript?session=${encodeURIComponent(sessionId)}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {'content-type': 'audio/wav', 'x-recording-sequence': String(sequence)},
    body: new Blob([Uint8Array.from(wav)], {type: 'audio/wav'}),
    signal: AbortSignal.timeout(25000),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(value.error?.message??'实时转写暂时不可用。'),{code:value.error?.code??'live_transcript_failed'});
  return typeof value?.data?.text === 'string' ? value.data.text : '';
}

/** Reuse an already running recorder context, especially after iOS user activation expires. */
export async function attachLiveMicrophone(stream: MediaStream, push: (pcm: Int16Array) => void, existing?:AudioContext) {
  const Context = globalThis.AudioContext;
  if (!existing&&!Context) throw Error('此浏览器不支持实时转写，录音仍可保存并在课后整理。');
  const context = existing??new Context();
  const owned=!existing;
  try{
    if(!context.audioWorklet||typeof AudioWorkletNode==='undefined')throw Error('此浏览器不支持实时转写，录音仍可保存并在课后整理。');
    await resumeLiveAudio(context);
    await context.audioWorklet.addModule('/live-pcm-worklet.js');
    const source = context.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(context, 'live-pcm');
    const mute = context.createGain();
    mute.gain.value = 0;
    node.port.onmessage = (event: MessageEvent<ArrayBuffer | Int16Array>) => {
      const pcm = event.data instanceof Int16Array ? event.data : new Int16Array(event.data);
      if (pcm.length) push(pcm);
    };
    source.connect(node);node.connect(mute);mute.connect(context.destination);
    return {resume:()=>resumeLiveAudio(context),async stop() {node.port.onmessage=null;source.disconnect();node.disconnect();mute.disconnect();if(owned)await context.close().catch(()=>{});}};
  }catch(error){if(owned)await context.close().catch(()=>{});throw error;}
}
export async function resumeLiveAudio(context:AudioContext){
 const running=()=>context.state==='running';
 if(running())return;
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  await Promise.race([context.resume(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('实时转写尚未启动，请再次点击开启。')),3000);})]);
  if(!running())throw Error('实时转写尚未启动，请再次点击开启。');
 }finally{clearTimeout(timer);}
}
