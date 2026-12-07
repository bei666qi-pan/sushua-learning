import {parseModelTarget} from './model-routing-config';
export const ASR_PROVIDERS=['mimo','minimax'] as const;
export type AsrProvider=typeof ASR_PROVIDERS[number];
export type AsrEnvironment=Readonly<Record<string,string|undefined>>;
export function asrProvider(env:AsrEnvironment):AsrProvider{
 const value=env.ASR_PRIMARY_PROVIDER??'mimo';
 if(!ASR_PROVIDERS.includes(value as AsrProvider))throw Error('asr_config_invalid');
 return value as AsrProvider;
}
export function asrTarget(env:AsrEnvironment,provider=asrProvider(env)){
 return parseModelTarget({provider,model:provider==='mimo'?'mimo-v2.5-asr':'asr-1.0',baseUrl:provider==='mimo'?(env.MIMO_ASR_BASE_URL??env.MIMO_BASE_URL??'https://api.xiaomimimo.com/v1'):(env.MINIMAX_BASE_URL??'https://api.minimax.cn/v1')},provider);
}
export function asrKey(env:AsrEnvironment,provider=asrProvider(env)){
 return (env[provider.toUpperCase()+'_ASR_API_KEY']||env[provider.toUpperCase()+'_API_KEY'])?.trim()??'';
}
export function validAsrSelection(value:unknown):value is {version:number;primary:AsrProvider}{
 const b=value as Record<string,unknown>|null;
 return !!b&&Object.keys(b).sort().join(',')==='primary,version'&&Number.isSafeInteger(b.version)&&Number(b.version)>=0&&ASR_PROVIDERS.includes(b.primary as AsrProvider);
}
