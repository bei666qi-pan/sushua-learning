export type ModelUsage = {
  inputTokens:number; cachedTokens:number; outputTokens:number;
  cost:string; currency:string;
  unitRates:{schemaVersion:1;basis:'rate_calculated';version:string;inputPerMillion:string;
    cachedInputPerMillion:string;outputPerMillion:string;rounding:'ceil_6'};
};

/** Input tokens include cached tokens. Rates are currency units per million tokens. */
export function calculateModelUsage(tokens:unknown,rates:unknown):ModelUsage {
  if(!record(tokens)||!keys(tokens,['inputTokens','cachedTokens','outputTokens'])
    ||!count(tokens.inputTokens)||!count(tokens.cachedTokens)||!count(tokens.outputTokens)
    ||tokens.cachedTokens>tokens.inputTokens) throw new Error('invalid_model_usage');
  if(!record(rates)||!keys(rates,['version','currency','inputPerMillion','cachedInputPerMillion','outputPerMillion'])
    ||typeof rates.version!=='string'||! /^[a-zA-Z0-9_.-]{1,120}$/.test(rates.version)
    ||typeof rates.currency!=='string'||!/^[A-Z]{3}$/.test(rates.currency)
    ||!decimal(rates.inputPerMillion)||!decimal(rates.cachedInputPerMillion)||!decimal(rates.outputPerMillion)) throw new Error('invalid_model_rates');
  const numerator=BigInt(tokens.inputTokens-tokens.cachedTokens)*micros(rates.inputPerMillion)
    +BigInt(tokens.cachedTokens)*micros(rates.cachedInputPerMillion)+BigInt(tokens.outputTokens)*micros(rates.outputPerMillion);
  const costMicros=(numerator+999999n)/1000000n;
  if(costMicros>99999999999999n) throw new Error('model_cost_overflow');
  return {inputTokens:tokens.inputTokens,cachedTokens:tokens.cachedTokens,outputTokens:tokens.outputTokens,
    cost:`${costMicros/1000000n}.${String(costMicros%1000000n).padStart(6,'0')}`,currency:rates.currency,
    unitRates:{schemaVersion:1,basis:'rate_calculated',version:rates.version,inputPerMillion:rates.inputPerMillion,
      cachedInputPerMillion:rates.cachedInputPerMillion,outputPerMillion:rates.outputPerMillion,rounding:'ceil_6'}};
}

/** Recompute untrusted receipts rather than accepting caller-supplied cost or metadata. */
export function parseModelUsage(value:unknown):ModelUsage {
  if(!record(value)||!keys(value,['inputTokens','cachedTokens','outputTokens','cost','currency','unitRates'])
    ||!record(value.unitRates)||!keys(value.unitRates,['schemaVersion','basis','version','inputPerMillion','cachedInputPerMillion','outputPerMillion','rounding'])
    ||value.unitRates.schemaVersion!==1||value.unitRates.basis!=='rate_calculated'||value.unitRates.rounding!=='ceil_6') throw new Error('invalid_model_usage');
  const rates=value.unitRates;
  const calculated=calculateModelUsage({inputTokens:value.inputTokens,cachedTokens:value.cachedTokens,outputTokens:value.outputTokens},
    {version:rates.version,currency:value.currency,inputPerMillion:rates.inputPerMillion,cachedInputPerMillion:rates.cachedInputPerMillion,outputPerMillion:rates.outputPerMillion});
  if(calculated.cost!==value.cost) throw new Error('invalid_model_cost');
  return calculated;
}

function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value);}
function keys(value:Record<string,unknown>,allowed:string[]){return Object.keys(value).length===allowed.length&&Object.keys(value).every(key=>allowed.includes(key));}
function count(value:unknown):value is number{return typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=2147483647;}
function decimal(value:unknown):value is string{return typeof value==='string'&&/^(?:0|[1-9][0-9]{0,7})(?:\.[0-9]{1,6})?$/.test(value);}
function micros(value:string){const [integer,fraction='']=value.split('.');return BigInt(integer)*1000000n+BigInt(fraction.padEnd(6,'0'));}
