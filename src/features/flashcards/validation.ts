/** 闪卡特性共享校验。新代码统一从这里取，避免 uuid 正则/内容规则在各文件复制。 */
export function isUuid(value:unknown):value is string{
  return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}
export function isRecord(value:unknown):value is Record<string,unknown>{
  return value!==null&&typeof value==='object'&&!Array.isArray(value);
}
/** 卡组标题：已 trim、1-200 字（按码点）、无控制字符。 */
export function isValidDeckTitle(value:unknown):value is string{
  return typeof value==='string'&&value.trim()===value&&value.length>0&&[...value].length<=200&&!/[\u0000-\u001f\u007f]/.test(value);
}
/** 卡片正/反面：trim 后 1-20000 字，允许换行/制表符，禁止其他控制字符。 */
export function isValidCardContent(value:unknown):value is string{
  return typeof value==='string'&&value.trim().length>0&&[...value.trim()].length<=20000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}
export function isCursor(value:unknown):value is string{
  return typeof value==='string'&&value.length>0&&value.length<=2048&&/^[A-Za-z0-9_-]+$/.test(value);
}
export function apiEnvelope(value:unknown):value is {data:unknown;meta:Record<string,unknown>}{
  return isRecord(value)&&isRecord(value.meta)&&value.meta.schema_version==='sushua.api.v1'&&isUuid(value.meta.request_id);
}
/** 读取 JSON 请求体，超过 limit 抛 too_large。 */
export async function readJsonBody(request:Request,limit=262144):Promise<unknown>{
  if(!request.body)throw new Error('invalid');
  const reader=request.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let bytes=0,text='';
  try{
    for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>limit){await reader.cancel();throw new Error('too_large');}text+=decoder.decode(part.value,{stream:true});}
    return JSON.parse(text+decoder.decode()) as unknown;
  }finally{reader.releaseLock();}
}

// re-encoded to UTF-8 (was GBK); content unchanged.
