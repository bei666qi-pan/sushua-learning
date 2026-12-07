import {AsyncLocalStorage} from 'node:async_hooks';
import {isAudioSourceLanguage, type AudioSourceLanguage} from './source-language';

const state=globalThis as typeof globalThis & {__sushuaAudioLanguage?:AsyncLocalStorage<AudioSourceLanguage | null>};
const storage=state.__sushuaAudioLanguage??=new AsyncLocalStorage<AudioSourceLanguage | null>();
export function currentAudioSourceLanguage(): AudioSourceLanguage | undefined { return storage.getStore()??undefined; }
export function withAudioSourceLanguage<T>(value: unknown, operation:()=>T): T {
 return storage.run(isAudioSourceLanguage(value)?value:null,operation);
}
