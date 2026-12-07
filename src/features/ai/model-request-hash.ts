import {currentGenerationLocale} from '@/i18n/generation';
import {validateModelImages} from './model-images';
import {createHash} from 'node:crypto';
import type {ModelGenerationRequest} from './model-provider';

/** Private audit fingerprint; never stores the source payload itself. */
export function hashModelGenerationRequest(request:ModelGenerationRequest):string{
  const ancestors=new Set<object>();
  function canonical(value:unknown):string{
    if(value===null)return 'null';
    if(typeof value==='string'||typeof value==='boolean')return JSON.stringify(value);
    if(typeof value==='number'&&Number.isFinite(value))return JSON.stringify(value);
    if(typeof value!=='object'||value===null||ancestors.has(value))throw new Error('invalid_model_request');
    if(!Array.isArray(value)&&Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null)throw new Error('invalid_model_request');
    ancestors.add(value);
    try{
      if(Array.isArray(value))return '['+Array.from(value,item=>canonical(item)).join(',')+']';
      return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical((value as Record<string,unknown>)[key])).join(',')+'}';
    }finally{ancestors.delete(value);}
  }
  try{
    const images=validateModelImages(request).map(({sourceId,sha256,mediaType})=>({sourceId,sha256,mediaType}));
    const payload=canonical({...((images.length)?{images}:{}),schemaVersion:request.schemaVersion,taskType:request.taskType,responseSchema:request.responseSchema,input:currentGenerationLocale() !== "zh-CN" && request.input.outputLocale === undefined ? {...request.input,outputLocale:currentGenerationLocale()} : request.input});
    return createHash('sha256').update('sushua.model-input.v1\n').update(payload).digest('hex');
  }catch{throw new Error('invalid_model_request');}
}
