export const ENERGY_KINDS=['chat','document','audio','questions','cards','speech','image'] as const;
export type EnergyKind=typeof ENERGY_KINDS[number];
export type EnergyConfig={registered:{capacity:number;recoverySeconds:number};guest:{capacity:number;recoverySeconds:number};registrationReward:number;invitationReward:number;invitationDailyLimit:number;prices:Record<EnergyKind,{units:number;points:number}>};
export const DEFAULT_ENERGY_CONFIG:EnergyConfig={registered:{capacity:200,recoverySeconds:180},guest:{capacity:40,recoverySeconds:360},registrationReward:200,invitationReward:100,invitationDailyLimit:10,prices:{chat:{units:1,points:1},document:{units:10,points:5},audio:{units:300000,points:5},questions:{units:5,points:1},cards:{units:5,points:1},speech:{units:1000,points:2},image:{units:1,points:3}}};
const positive=(v:unknown,max=1_000_000):v is number=>Number.isSafeInteger(v)&&Number(v)>0&&Number(v)<=max;
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>k in v);
export function parseEnergyConfig(value:unknown):EnergyConfig{
 if(value&&typeof value==='object'&&'prices' in value&&value.prices&&typeof value.prices==='object')value={...value,prices:{image:{units:1,points:3},...value.prices}};
 if(!exact(value,['registered','guest','registrationReward','invitationReward','invitationDailyLimit','prices']))throw Error('invalid_energy_config');
 for(const kind of ['registered','guest']){const p=value[kind];if(!exact(p,['capacity','recoverySeconds'])||!positive(p.capacity)||!positive(p.recoverySeconds,86400))throw Error('invalid_energy_config');}
 for(const key of ['registrationReward','invitationReward','invitationDailyLimit'])if(!Number.isSafeInteger(value[key])||Number(value[key])<0||Number(value[key])>1_000_000)throw Error('invalid_energy_config');
 if(!exact(value.prices,[...ENERGY_KINDS]))throw Error('invalid_energy_config');
 for(const price of Object.values(value.prices))if(!exact(price,['units','points'])||!positive(price.units,86400000)||!positive(price.points))throw Error('invalid_energy_config');
 return structuredClone(value) as EnergyConfig;
}
export function energyCost(config:EnergyConfig,kind:EnergyKind,quantity:number){
 if(!Number.isSafeInteger(quantity)||quantity<0||quantity>86400000)throw Error('invalid_energy_quantity');
 return Math.ceil(quantity/config.prices[kind].units)*config.prices[kind].points;
}
export function recoverEnergy(input:{daily:number;capacity:number;recoverySeconds:number;anchor:number},now:number){
 if(now<input.anchor)return {daily:input.daily,anchor:input.anchor};
 const ticks=Math.floor((now-input.anchor)/(input.recoverySeconds*1000));
 const daily=Math.min(input.capacity,input.daily+ticks);
 return {daily,anchor:daily===input.capacity?now:input.anchor+ticks*input.recoverySeconds*1000};
}
export type EnergySnapshot={accountId:string;kind:'guest'|'user';daily:number;bonus:number;capacity:number;recoverySeconds:number;nextRecoveryAt:string|null;serverTime:string;unlimited:boolean;version:number;prices:EnergyConfig['prices'];registrationReward:number;invitationReward:number;invitationDailyLimit:number;invitationRemaining:number;inviteCode:string|null;invitedCount:number};
export const ENERGY_MESSAGES:Record<string,string>={energy_request_uncertain:'上次回复尚未确认，收到的内容已保留。可修改问题后重新发送。',energy_insufficient:'体力不足，已保留当前内容。可等待恢复，或点击体力条获取更多体力。',energy_confirmation_required:'实际用量超过原先预估，已保留成果。请确认补充体力后继续。',account_banned:'此账号已被停用，请联系管理员。',authentication_required:'登录已失效，请重新登录。',energy_request_running:'这条请求正在处理，请稍后再试。',energy_idempotency_conflict:'请求内容已变化，请重新提交。',energy_not_found:'这项任务已更新，请重新读取。'};

/** Legacy background jobs stored only public text; newer request errors carry their code. */
export function energyFailureCode(message:string|null|undefined){
 if(!message)return undefined;
 for(const code of ['energy_insufficient','energy_confirmation_required'])if(message===ENERGY_MESSAGES[code])return code;
 if(message==='体力不足，已保留成果。补充体力后可重试。')return 'energy_insufficient';
 if(message==='实际用量超过预估。点击首页体力条，补充并继续。')return 'energy_confirmation_required';
 return undefined;
}
