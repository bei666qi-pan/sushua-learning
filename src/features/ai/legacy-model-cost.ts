import {calculateModelUsage} from './model-usage';
import {usageFromApi} from '@/lib/pricing';
export const MIMO_PRO_RATES={version:'mimo-v2.6-pro-cny-estimate-20261012',currency:'CNY',inputPerMillion:'3',cachedInputPerMillion:'0.025',outputPerMillion:'6'};
export function modelRates(env:Readonly<Record<string,string|undefined>>,provider:string,model:string,inputTokens=0,at=new Date()){
 // API-equivalent cost also applies to subscription credentials. Never guess an Auto route's model.
 if(provider==='volcano'&&['deepseek-v4.1-flash','deepseek-v4-1-flash','deepseek-v4-1-flash-260910','deepseek-v4-1-flash-261017'].includes(model)){
  const local=new Date(at.getTime()+8*3600000),hour=local.getUTCHours(),day=local.getUTCDay();
  const peak=day>=1&&day<=5&&((hour>=9&&hour<12)||(hour>=14&&hour<18));
  return {version:'volcano-deepseek-v4.1-flash-api-20261103-'+(peak?'peak':'offpeak'),currency:'CNY',inputPerMillion:peak?'2':'1',cachedInputPerMillion:peak?'0.04':'0.02',outputPerMillion:peak?'8':'4'};
 }
 if(provider==='mimo'&&model==='mimo-v2.6-pro')return MIMO_PRO_RATES;
 if(provider==='minimax'&&model==='MiniMax-M3')return inputTokens>512000?{...MINIMAX_M3_RATES,version:'minimax-m3-api-long-20261103',inputPerMillion:'4.20',cachedInputPerMillion:'0.84',outputPerMillion:'16.80'}:MINIMAX_M3_RATES;
 const configured=env.AI_MODEL_RATES_JSON?JSON.parse(env.AI_MODEL_RATES_JSON):{};
 // Provider-keyed rates survive a primary/backup swap; never apply MiniMax rates to MiMo.
 if(configured[provider])return configured[provider];
 const routing=env.AI_MODEL_ROUTING_JSON?JSON.parse(env.AI_MODEL_ROUTING_JSON):{};
 for(const slot of ['primary','fallback'])if(routing[slot]?.provider===provider&&routing[slot]?.model===model&&configured[slot])return configured[slot];
 return null;
}
export const MINIMAX_M3_RATES={version:'minimax-m3-cny-20260908',currency:'CNY',inputPerMillion:'2.10',cachedInputPerMillion:'0.42',outputPerMillion:'8.40'};
/** Published token rates are estimates, not subscription invoices. Unknown plans
 * retain call counts and an explicit unpriced receipt. */
export function legacyModelCost(usage:unknown,env:Readonly<Record<string,string|undefined>>,at=new Date()){
 const data=(usage??{}) as Record<string,unknown>,provider=String(data.provider??'unknown'),model=String(data.model??'unknown');
 const tokens=usageFromApi(usage);const rates=modelRates(env,provider,model,tokens.hitTokens+tokens.missTokens,at);
 if(!rates||rates.currency!=='CNY')return {fen:null,tokens,provider,model,basis:'unpriced' as const};
 const receipt=calculateModelUsage({inputTokens:tokens.hitTokens+tokens.missTokens,cachedTokens:tokens.hitTokens,outputTokens:tokens.outputTokens},rates);
 return {fen:Number(receipt.cost.replace('.',''))/10000,tokens,provider,model,basis:'estimated' as const};
}
