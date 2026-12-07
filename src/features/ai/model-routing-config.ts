export const ROUTING_PROVIDERS=['mimo','minimax','volcano'] as const;
export type RoutingProvider=typeof ROUTING_PROVIDERS[number];
export type ModelTarget={provider:RoutingProvider;baseUrl:string;model:string};
export type ModelRoutingConfig = {primary:ModelTarget;fallback:ModelTarget};

// Exact destinations, not suffix matches or caller-provided allowlists.
// Transport adapters must additionally disable redirects and enforce egress policy.
const endpoints = {
  mimo:['https://api.xiaomimimo.com/v1','https://token-plan-cn.xiaomimimo.com/v1','https://token-plan-sgp.xiaomimimo.com/v1','https://token-plan-ams.xiaomimimo.com/v1'],
  minimax:['https://api.minimaxi.com/v1','https://api.minimax.io/v1','https://api.minimax.cn/v1'],
  volcano:['https://ark.cn-beijing.volces.com/api/v3','https://ark.cn-beijing.volces.com/api/plan/v3','https://ark.cn-beijing.volces.com/api/coding/v3'],
} as const;

/** Public configuration only. Secret values must travel through a separate path. */
export function parseModelRoutingConfig(value:unknown):ModelRoutingConfig {
  if(!record(value)||!keys(value,['primary','fallback'])) throw new Error('invalid_model_routing');
  const primary=parseRoutingTarget(value.primary),fallback=parseRoutingTarget(value.fallback);
  if(primary.provider===fallback.provider)throw new Error('invalid_model_routing');
  return {primary,fallback};
}

export function parseModelTarget<P extends keyof typeof endpoints>(value:unknown,provider:P):{provider:P;baseUrl:string;model:string}{
  if(!record(value)||!keys(value,['provider','baseUrl','model'])||value.provider!==provider) throw new Error('invalid_model_routing');
  if(typeof value.baseUrl!=='string') throw new Error('invalid_model_endpoint');
  const baseUrl=value.baseUrl.endsWith('/')?value.baseUrl.slice(0,-1):value.baseUrl;
  if(!(endpoints[provider] as readonly string[]).includes(baseUrl)) throw new Error('invalid_model_endpoint');
  if(typeof value.model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,159}$/.test(value.model)) throw new Error('invalid_model_identifier');
  return {provider,baseUrl,model:value.model};
}
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value);}
function keys(value:Record<string,unknown>,allowed:string[]){return Object.keys(value).length===allowed.length&&Object.keys(value).every(key=>allowed.includes(key));}

export function parseRoutingTarget(value:unknown):ModelTarget{
 if(!record(value)||!ROUTING_PROVIDERS.includes(value.provider as RoutingProvider))throw new Error('invalid_model_routing');
 return parseModelTarget(value,value.provider as RoutingProvider);
}
export function primaryModelTarget(env:Readonly<Record<string,string|undefined>>):ModelTarget{
 if(env.AI_MODEL_ROUTING_JSON)return parseRoutingTarget(JSON.parse(env.AI_MODEL_ROUTING_JSON).primary);
 const provider:RoutingProvider=ROUTING_PROVIDERS.includes(env.AI_PRIMARY_PROVIDER as RoutingProvider)?env.AI_PRIMARY_PROVIDER as RoutingProvider:
  modelApiKey(env,'volcano')?'volcano':modelApiKey(env,'minimax')?'minimax':modelApiKey(env,'mimo')?'mimo':'minimax';
 return configuredModelTarget(env,provider);
}
export function configuredModelTarget(env:Readonly<Record<string,string|undefined>>,provider:RoutingProvider):ModelTarget{
 const prefix=provider.toUpperCase();
 return parseModelTarget({provider,baseUrl:env[prefix+'_BASE_URL']??{mimo:'https://token-plan-cn.xiaomimimo.com/v1',minimax:'https://api.minimax.cn/v1',volcano:'https://ark.cn-beijing.volces.com/api/v3'}[provider],model:env[prefix+'_MODEL']??{mimo:'mimo-v2.6-pro',minimax:'MiniMax-M3',volcano:''}[provider]},provider);
}
export function modelApiKey(env:Readonly<Record<string,string|undefined>>,provider:RoutingProvider){return env[provider.toUpperCase()+'_API_KEY']?.trim();}

/** Explicit primary/backup first; the remaining configured service is the final fallback. */
export function modelRoutingTargets(env:Readonly<Record<string,string|undefined>>):ModelTarget[]{
 const value=env.AI_MODEL_ROUTING_JSON?JSON.parse(env.AI_MODEL_ROUTING_JSON):undefined;
 const routing=value?.fallback?parseModelRoutingConfig(value):undefined;
 const targets=routing?[routing.primary,routing.fallback]:[primaryModelTarget(env)];
 for(const provider of ['volcano','minimax','mimo'] as const){
  if(modelApiKey(env,provider)&&!targets.some(target=>target.provider===provider))targets.push(configuredModelTarget(env,provider));
 }
 return targets;
}
