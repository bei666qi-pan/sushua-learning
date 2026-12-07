/** MediaRecorder pauses do not belong to the audio timeline. Timer ticks may be throttled. */
export function createRecordingClock(now=()=>performance.now()) {
 let elapsed=0,started:number|undefined;
 return {
  start(offset=0){elapsed=offset;started=now();},
  pause(){if(started!==undefined)elapsed+=now()-started;started=undefined;},
  resume(){if(started===undefined)started=now();},
  milliseconds(){return elapsed+(started===undefined?0:now()-started);},
  seconds(){return Math.floor((elapsed+(started===undefined?0:now()-started))/1000);},
 };
}
