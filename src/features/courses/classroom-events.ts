/** The classroom owns one authorized player for whole-recording and timed requests. */
export const CLASSROOM_PLAYBACK_EVENT='sushua:classroom-playback';
export type ClassroomPlaybackRequest={sessionId:string;seconds:number};
export function requestClassroomPlayback(sessionId:string,seconds=0){
 window.dispatchEvent(new CustomEvent<ClassroomPlaybackRequest>(CLASSROOM_PLAYBACK_EVENT,{detail:{sessionId,seconds}}));
}
