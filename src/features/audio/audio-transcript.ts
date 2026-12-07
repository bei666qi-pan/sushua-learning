/** Provider-neutral persisted transcript; historical Volcano sources remain readable. */
export type AudioTranscript={provider:'mimo'|'minimax'|'volcano'|'ffmpeg'|'mixed';model:string;requestId:string;durationMs:number;text:string;attempts?:AsrAttempt[];recognitions?:Array<{provider:string;model:string;requestId:string;startMs:number;endMs:number;attempts?:AsrAttempt[]}>;segments:Array<{text:string;startMs:number;endMs:number}>};

export type AsrAttempt={provider:'mimo'|'minimax';model:string;status:'sent'|'succeeded'|'rate_limited'|'truncated'|'no_speech'|'unknown';requestId?:string;finishReason?:string};
