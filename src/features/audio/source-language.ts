export const audioSourceLanguages = ['auto','zh','en','ja','ko','es'] as const;
export type AudioSourceLanguage = typeof audioSourceLanguages[number];
export function isAudioSourceLanguage(value: unknown): value is AudioSourceLanguage {
 return typeof value==='string' && (audioSourceLanguages as readonly string[]).includes(value);
}

/** No value means a legacy client and keeps the existing provider policy. */
export function audioSourceLanguage(request: Request): AudioSourceLanguage | undefined {
 const value=request.headers.get('x-sushua-audio-language');
 if(value===null)return undefined;
 if(!isAudioSourceLanguage(value))throw Error('invalid_audio_language');
 return value;
}
