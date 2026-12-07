import {createS3Client} from './s3-client';
import {createHash} from 'node:crypto';
import {PutObjectCommand,type S3ClientConfig} from '@aws-sdk/client-s3';
import {validateObjectRef,type ObjectRef} from './storage';

/** Content-addressed IR and parser evidence; never overwrites an uploaded original. */
export function createS3IrWriter(input:{bucket:string;clientConfig?:S3ClientConfig}){
 if(!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(input.bucket))throw new Error('invalid_storage_bucket');
 const client=createS3Client(input.clientConfig??{});
 async function writeObject(ref:ObjectRef,body:Buffer,signal:AbortSignal,kind:'ir'|'asr'|'baidu-ocr'|'markitdown'|'page-analysis'|'native-render'|'ocr-input'|'ocr-recovery'|'visual'='ir'){
  if(signal.aborted)throw new Error('storage_write_aborted');
  validateObjectRef(ref);
  const parts=ref.key.split('/');
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const sha256=createHash('sha256').update(body).digest('hex');
  const isPng=(kind==='ocr-input'||kind==='visual')&&parts[5]?.endsWith('.png');
  const isPdf=kind==='native-render'||(kind==='ocr-input'&&!isPng);
  const maxBytes=isPng?7:isPdf?128:kind==='ocr-recovery'?0.125:['baidu-ocr','markitdown','page-analysis'].includes(kind)?64:kind==='asr'?2:32;
  const nameOk=kind==='visual'?parts[5]===`${sha256}.png`
   :kind==='asr'?/^([0-9a-f]{64})\.json$/.test(parts[5]??'')
   :kind==='ocr-input'?new RegExp(`^(?:[1-9][0-9]{0,3}|10000)-${sha256}\\.${isPng?'png':'pdf'}$`).test(parts[5]??'')
   :kind==='page-analysis'?new RegExp(`^(?:full-)?${sha256}\\.json$`).test(parts[5]??'')
   :parts[5]===`${sha256}.${isPdf?'pdf':'json'}`;
  if(parts.length!==6||!parts.slice(1,4).every(value=>uuid.test(value))
   ||parts[4]!==kind||!nameOk
   ||(isPng&&!body.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))||(isPdf&&body.subarray(0,5).toString()!=='%PDF-')||body.length<1||body.length>maxBytes*1024*1024)throw new Error('invalid_ir_object');
  try{
   await client.send(new PutObjectCommand({Bucket:input.bucket,Key:ref.key,Body:body,
    ContentType:isPng?'image/png':isPdf?'application/pdf':'application/json',ContentLength:body.length,Metadata:{sha256}}),{abortSignal:signal});
  }catch{
   throw new Error(signal.aborted?'storage_write_aborted':'storage_write_failed');
  }
 }
 return {
  write:(ref:ObjectRef,body:Buffer,signal:AbortSignal)=>writeObject(ref,body,signal,'ir'),
  writeCheckpoint:(ref:ObjectRef,body:Buffer,signal:AbortSignal)=>writeObject(ref,body,signal,'asr'),
  writeEvidence:async(ref:ObjectRef,body:Buffer,signal:AbortSignal)=>{
   const kind=ref.key.split('/')[4];
   if(kind!=='baidu-ocr'&&kind!=='markitdown'&&kind!=='page-analysis'&&kind!=='native-render'&&kind!=='ocr-input'&&kind!=='ocr-recovery'&&kind!=='visual')throw new Error('invalid_ir_object');
   return writeObject(ref,body,signal,kind);
  },
 };
}
