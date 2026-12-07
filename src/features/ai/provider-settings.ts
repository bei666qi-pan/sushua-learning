import {asrTarget,asrKey,asrProvider,validAsrSelection,type AsrProvider} from './asr-config';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync,renameSync,openSync,closeSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {parseModelTarget,parseModelRoutingConfig,configuredModelTarget,primaryModelTarget,modelApiKey,modelRoutingTargets,ROUTING_PROVIDERS,type RoutingProvider} from './model-routing-config';
type Env=Readonly<Record<string,string|undefined>>;
const providers=['mimo','minimax','deepseek','volcano'] as const;
type Provider=typeof providers[number];
type Settings={provider:Provider;baseUrl:string;model:string;apiKey:string};
type State={version:number;providers:Partial<Record<Provider,Settings>>;updatedAt:string;asr?:{primary:AsrProvider};selection?:{primary:RoutingProvider;fallback:RoutingProvider}};
const location=(env:Env)=>env.DATA_DIR??join(process.cwd(),'data');
function readState(env:Env):State{const dir=location(env),file=join(dir,'ai-providers.json');if(!existsSync(file))return {version:0,providers:{},updatedAt:''};try{const payload=JSON.parse(readFileSync(file,'utf8')),key=readFileSync(join(dir,'ai-provider.key')),decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(payload.iv,'hex'));decipher.setAuthTag(Buffer.from(payload.tag,'hex'));return JSON.parse(Buffer.concat([decipher.update(Buffer.from(payload.body,'hex')),decipher.final()]).toString('utf8'));}catch{throw Error('provider_settings_unavailable');}}
function validate(value:unknown):Settings&{version:number}{const b=value as Record<string,unknown>;if(!b||Object.keys(b).sort().join(',')!=='apiKey,baseUrl,model,provider,version'||!providers.includes(b.provider as Provider)||!Number.isSafeInteger(b.version)||Number(b.version)<0||typeof b.apiKey!=='string'||b.apiKey.length>4096||/[\r\n]/.test(b.apiKey)||typeof b.model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,159}$/.test(b.model))throw Error('invalid_provider_settings');const provider=b.provider as Provider;let baseUrl:string;if(provider==='deepseek'){baseUrl=String(b.baseUrl).replace(/\/$/,'');if(!['https://api.deepseek.com','https://api.deepseek.com/v1'].includes(baseUrl))throw Error('invalid_model_endpoint');}else baseUrl=parseModelTarget({provider,baseUrl:b.baseUrl,model:b.model},provider).baseUrl;return {provider,baseUrl,model:b.model,apiKey:b.apiKey.trim(),version:Number(b.version)};}
export function providerEnvironment(env:Env=process.env):Record<string,string|undefined>{const state=readState(env),result={...env};for(const [name,p] of Object.entries(state.providers)){if(!p)continue;const prefix=name.toUpperCase();result[prefix+'_API_KEY']=p.apiKey||env[prefix+'_API_KEY'];result[prefix+'_BASE_URL']=p.baseUrl;result[prefix+'_MODEL']=p.model;}
 if(state.asr)result.ASR_PRIMARY_PROVIDER=state.asr.primary;
 const initial=env.AI_MODEL_ROUTING_JSON?parseModelRoutingConfig(JSON.parse(env.AI_MODEL_ROUTING_JSON)):undefined;
 const selection=state.selection;
 const primary=selection?configuredModelTarget(result,selection.primary):initial?(state.providers[initial.primary.provider]?configuredModelTarget(result,initial.primary.provider):initial.primary):primaryModelTarget(result);
 const fallbackProvider=selection?.fallback??initial?.fallback.provider??(primary.provider==='volcano'?'minimax':'volcano');
 const fallback=selection?configuredModelTarget(result,fallbackProvider):initial?(state.providers[initial.fallback.provider]?configuredModelTarget(result,initial.fallback.provider):initial.fallback):result[fallbackProvider.toUpperCase()+'_MODEL']?configuredModelTarget(result,fallbackProvider):undefined;
 result.AI_PRIMARY_PROVIDER=primary.provider;
 if(fallback)result.AI_MODEL_ROUTING_JSON=JSON.stringify(parseModelRoutingConfig({primary,fallback}));
 return result;}
export type ProviderSecret={iv:string;tag:string;body:string};
export function sealProviderSecret(value:string,env:Env=process.env):ProviderSecret{
 const dir=location(env);mkdirSync(dir,{recursive:true});const keyFile=join(dir,'ai-provider.key');
 if(!existsSync(keyFile))try{writeFileSync(keyFile,randomBytes(32),{mode:0o600,flag:'wx'});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',readFileSync(keyFile),iv),body=Buffer.concat([cipher.update(value),cipher.final()]);
 return {iv:iv.toString('hex'),tag:cipher.getAuthTag().toString('hex'),body:body.toString('hex')};
}
export function openProviderSecret(value:ProviderSecret,env:Env=process.env){
 const decipher=createDecipheriv('aes-256-gcm',readFileSync(join(location(env),'ai-provider.key')),Buffer.from(value.iv,'hex'));decipher.setAuthTag(Buffer.from(value.tag,'hex'));return Buffer.concat([decipher.update(Buffer.from(value.body,'hex')),decipher.final()]).toString('utf8');
}
function persistState(dir:string,state:State){const serialized=JSON.stringify(sealProviderSecret(JSON.stringify(state),{DATA_DIR:dir}));const file=join(dir,'ai-providers.json');if(existsSync(file))writeFileSync(join(dir,'ai-providers.previous.json'),readFileSync(file),{mode:0o600});writeFileSync(file+'.tmp',serialized,{mode:0o600});renameSync(file+'.tmp',file);}

export function createProviderSettings(env:Env=process.env){return {
 read(){const state=readState(env),resolved=providerEnvironment(env);return {version:state.version,updatedAt:state.updatedAt,asr:{primary:asrProvider(resolved),model:asrTarget(resolved).model,fallback:asrProvider(resolved)==='mimo'?'minimax':null,configured:{mimo:!!asrKey(resolved,'mimo'),minimax:!!asrKey(resolved,'minimax')}},routingOrder:modelRoutingTargets(resolved).map(target=>target.provider),selection:resolved.AI_MODEL_ROUTING_JSON?{primary:JSON.parse(resolved.AI_MODEL_ROUTING_JSON).primary.provider,fallback:JSON.parse(resolved.AI_MODEL_ROUTING_JSON).fallback.provider}:{primary:resolved.AI_PRIMARY_PROVIDER,fallback:'volcano'},providers:providers.map(provider=>({provider,baseUrl:resolved[provider.toUpperCase()+'_BASE_URL']??({mimo:'https://token-plan-cn.xiaomimimo.com/v1',minimax:'https://api.minimax.cn/v1',deepseek:'https://api.deepseek.com',volcano:'https://ark.cn-beijing.volces.com/api/v3'})[provider],model:resolved[provider.toUpperCase()+'_MODEL']??({mimo:'mimo-v2.6-pro',minimax:'MiniMax-M3',deepseek:'deepseek-v4-flash',volcano:''})[provider],configured:!!resolved[provider.toUpperCase()+'_API_KEY']?.trim()}))};},
 save(value:unknown){const input=validate(value),dir=location(env);mkdirSync(dir,{recursive:true});const lock=join(dir,'ai-providers.lock');let fd:number;try{fd=openSync(lock,'wx',0o600);}catch{throw Error('provider_settings_conflict');}try{const state=readState(env);if(state.version!==input.version)throw Error('provider_settings_conflict');const prior=state.providers[input.provider];state.providers[input.provider]={provider:input.provider,baseUrl:input.baseUrl,model:input.model,apiKey:input.apiKey||prior?.apiKey||''};state.version++;state.updatedAt=new Date().toISOString();persistState(dir,state);return this.read();}finally{closeSync(fd);unlinkSync(lock);}}
 ,selectAsr(value:unknown){
  if(!validAsrSelection(value))throw Error('invalid_asr_selection');
  const dir=location(env);mkdirSync(dir,{recursive:true});const lock=join(dir,'ai-providers.lock');let fd:number;try{fd=openSync(lock,'wx',0o600);}catch{throw Error('provider_settings_conflict');}
  try{const state=readState(env);if(state.version!==value.version)throw Error('provider_settings_conflict');const resolved=providerEnvironment(env);
   for(const provider of value.primary==='mimo'?['mimo','minimax'] as const:['minimax'] as const){asrTarget(resolved,provider);if(!asrKey(resolved,provider))throw Error('invalid_provider_credentials');}
   state.asr={primary:value.primary};state.version++;state.updatedAt=new Date().toISOString();persistState(dir,state);return this.read();
  }finally{closeSync(fd);unlinkSync(lock);}
 }
 ,select(value:unknown){
  const b=value as Record<string,unknown>;
  if(!b||Object.keys(b).sort().join(',')!=='fallback,primary,version'||!ROUTING_PROVIDERS.includes(b.primary as RoutingProvider)||!ROUTING_PROVIDERS.includes(b.fallback as RoutingProvider)||b.primary===b.fallback||!Number.isSafeInteger(b.version)||Number(b.version)<0)throw Error('invalid_provider_selection');
  const dir=location(env);mkdirSync(dir,{recursive:true});const lock=join(dir,'ai-providers.lock');let fd:number;try{fd=openSync(lock,'wx',0o600);}catch{throw Error('provider_settings_conflict');}
  try{const state=readState(env);if(state.version!==b.version)throw Error('provider_settings_conflict');const resolved=providerEnvironment(env);for(const provider of [b.primary,b.fallback] as RoutingProvider[]){configuredModelTarget(resolved,provider);if(!modelApiKey(resolved,provider))throw Error('invalid_provider_credentials');}
   state.selection={primary:b.primary as RoutingProvider,fallback:b.fallback as RoutingProvider};state.version++;state.updatedAt=new Date().toISOString();persistState(dir,state);return this.read();
  }finally{closeSync(fd);unlinkSync(lock);}
 }
 };}
