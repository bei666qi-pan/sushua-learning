type Options = {
 recorder: MediaRecorder;
 stream: MediaStream;
 checkpoint: () => void;
 interrupt: () => void;
 ended: () => void;
 resume?: () => void;
 returned?: () => void;
};

/** Capture can outlive visibility, but cannot outlive a muted/ended microphone.
 * Follow Page Lifecycle hidden checkpoints; wake lock is only a foreground aid.
 */
export function protectRecording({recorder, stream, checkpoint, interrupt, ended, resume, returned}: Options) {
 const tracks = stream.getAudioTracks?.() ?? stream.getTracks();
 let disposed = false, lock: WakeLockSentinel | undefined, pending = false;
 let systemInterrupted = false, suspended = false;
 const removals: Array<() => void> = [];
 function listen(target: EventTarget, event: string, callback: () => void) {
  target.addEventListener?.(event, callback);
  removals.push(() => target.removeEventListener?.(event, callback));
 }
 function release() { const held=lock;lock=undefined;void held?.release().catch(()=>{}); }
 function active() { return !disposed && !suspended && document.visibilityState==='visible' && recorder.state==='recording'; }
 async function keepAwake() {
  if(!active()){release();return;}
  if(lock&&!lock.released||pending||!navigator.wakeLock)return;
  pending=true;
  try { const next=await navigator.wakeLock.request('screen');if(active())lock=next;else await next.release(); }
  catch { /* Unsupported, low-battery and denied locks never stop recording. */ }
  finally { pending=false; }
 }
 function flush() {
  if(disposed||recorder.state==='inactive')return;
  try { recorder.requestData(); } catch { /* A concurrent system stop emits the final data. */ }
  checkpoint();
 }
 function suspend() { if(recorder.state==='recording'){systemInterrupted=true;interrupt();}flush();release(); }
 function freeze() { suspended=true;flush();release(); }
 function canResume() { return !disposed&&!suspended&&recorder.state==='paused'&&tracks.every(track=>track.readyState!=='ended'&&!track.muted); }
 function check() {
  if(disposed)return;
  if(recorder.state==='inactive'||tracks.some(track=>track.readyState==='ended')){ended();return;}
  if(tracks.some(track=>track.muted)&&recorder.state==='recording')suspend();
  if(systemInterrupted&&canResume()&&resume){systemInterrupted=false;resume();}
  returned?.();void keepAwake();
 }
 function returnedToPage() { suspended=false;check(); }
 function visibility() { if(document.visibilityState==='hidden'){flush();release();}else returnedToPage(); }
 for(const track of tracks){listen(track,'mute',suspend);listen(track,'unmute',check);listen(track,'ended',ended);}
 listen(document,'visibilitychange',visibility);
 listen(document,'freeze',freeze);
 listen(document,'resume',returnedToPage);
 listen(window,'pagehide',freeze);
 listen(window,'pageshow',returnedToPage);
 listen(recorder,'pause',()=>void keepAwake());
 listen(recorder,'resume',()=>{systemInterrupted=false;void keepAwake();});
 listen(recorder,'stop',release);
 queueMicrotask(check);
 return {
  check,
  checkpoint:flush,
  canResume,
  cancelAutoResume(){systemInterrupted=false;},
  dispose(){disposed=true;for(const remove of removals)remove();release();},
 };
}

/** Capture Next/client links as well as full-document navigation. */
export function guardRecordingNavigation(checkpoint:()=>void, {persistent = false}: {persistent?:boolean} = {}) {
 let approved=false;
 let reset:ReturnType<typeof setTimeout>|undefined;
 function unload(event:BeforeUnloadEvent) {
  checkpoint();if(approved)return;event.preventDefault();event.returnValue='';
 }
 function click(event:MouseEvent) {
  if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  const link=(event.target as Element|null)?.closest?.<HTMLAnchorElement>('a[href]');
  if(!link||link.download||link.target&&link.target!=='_self')return;
  const url=new URL(link.href,window.location.href);
  if(persistent && url.origin === window.location.origin)return;
  if(!['http:','https:'].includes(url.protocol)||url.origin===window.location.origin&&url.pathname===window.location.pathname&&url.search===window.location.search)return;
  if(!window.confirm('离开会中断录音，已保存内容可在本机找回。确定离开？')){event.preventDefault();event.stopImmediatePropagation();return;}
  checkpoint();approved=true;reset=setTimeout(()=>{approved=false;},0);
 }
 window.addEventListener('beforeunload',unload);
 document.addEventListener('click',click,true);
 return ()=>{clearTimeout(reset);window.removeEventListener('beforeunload',unload);document.removeEventListener('click',click,true);};
}

/** Hold the native browser lock until capture and its final local writes end. */
export async function acquireRecordingLease(): Promise<() => void> {
 if(!navigator.locks)return ()=>{};
 return new Promise((resolve,reject)=>{
  void navigator.locks.request('sushua:classroom-capture',{ifAvailable:true},async lock=>{
   if(!lock){reject(Error('其他页面正在录音，请回到原页面。'));return;}
   let release=()=>{};
   const held=new Promise<void>(done=>{release=done;});
   resolve(release);
   await held;
  }).catch(reject);
 });
}
