import type {TenantTransaction} from '@/db/postgres/runtime';
import {openProviderSecret,type ProviderSecret} from './provider-settings';
export type EmbeddingPolicy={id:boolean;version:number;mode:'auto'|'subscription_only'|'metered_only'|'disabled';model:string;timeout_ms:number;input_per_million:string|number|null;rate_version:string;secret:ProviderSecret|null};
export type EmbeddingConfig={mode:EmbeddingPolicy['mode'];model:string;timeoutMs:number;inputPerMillion:string|null;rateVersion:string};
export function parseEmbeddingConfig(value:unknown):EmbeddingConfig{
 const p=value as Record<string,unknown>;
 if(!p||Object.keys(p).sort().join(',')!=='inputPerMillion,mode,model,rateVersion,timeoutMs'||!['auto','subscription_only','metered_only','disabled'].includes(String(p.mode))||typeof p.model!=='string'||!/^(doubao-embedding-vision(-251215)?|ep-[a-zA-Z0-9-]{1,120})$/.test(p.model)||!Number.isInteger(p.timeoutMs)||Number(p.timeoutMs)<1000||Number(p.timeoutMs)>30000||!(p.inputPerMillion===null||typeof p.inputPerMillion==='string'&&/^(0|[1-9][0-9]{0,5})(\.[0-9]{1,6})?$/.test(p.inputPerMillion)&&Number(p.inputPerMillion)>0&&Number(p.inputPerMillion)<=100000)||typeof p.rateVersion!=='string'||!/^[a-zA-Z0-9_.-]{1,120}$/.test(p.rateVersion))throw Error('invalid_embedding_config');
 return p as EmbeddingConfig;
}
export async function readEmbeddingPolicy(tx:TenantTransaction){return (await tx.query<{data:EmbeddingPolicy}>('SELECT library_embedding_policy_v1() AS data')).rows[0].data;}
export function meteredEmbeddingKey(policy:EmbeddingPolicy){if(!policy.secret)return undefined;return openProviderSecret(policy.secret);}
