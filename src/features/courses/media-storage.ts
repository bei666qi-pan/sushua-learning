import type {TenantTransaction} from '@/db/postgres/runtime';
import {createS3Client} from '../storage/s3-client';
import {s3EndpointConfig} from '../storage/endpoint-config';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {randomUUID} from 'node:crypto';
import {PutObjectCommand,GetObjectCommand,HeadObjectCommand} from '@aws-sdk/client-s3';
import {getSignedUrl} from '@aws-sdk/s3-request-presigner';
function client(){return createS3Client({requestChecksumCalculation:'WHEN_REQUIRED',region:process.env.S3_REGION,...s3EndpointConfig(process.env),credentials:{accessKeyId:process.env.S3_ACCESS_KEY_ID??'',secretAccessKey:process.env.S3_SECRET_ACCESS_KEY??''}});}
export async function putCourseMedia(key:string,bytes:Buffer,mime:string,transaction?:TenantTransaction){
 const workspace=key.split('/')[1];if(!/^[a-f0-9-]{36}$/.test(workspace??''))throw Error('invalid_media_key');
 const write=async(tx:TenantTransaction)=>{await tx.query('SELECT lock_learning_data_media_v1($1)',[workspace]);await client().send(new PutObjectCommand({Bucket:process.env.S3_BUCKET,Key:key,Body:bytes,ContentType:mime}),{abortSignal:AbortSignal.timeout(15000)});};
 // A caller already holding admission must not open a second transaction that waits on it.
 if(transaction)await write(transaction);else await getPostgresServerRuntime().withTenant({learnerId:randomUUID()},write);
}
export async function getCourseMedia(key:string){const r=await client().send(new GetObjectCommand({Bucket:process.env.S3_BUCKET,Key:key}));return Buffer.from(await r.Body!.transformToByteArray());}
export type CourseMediaUrlOptions={expiresIn?:number;filename?:string;download?:boolean};
export async function courseMediaUrl(key:string,options:CourseMediaUrlOptions={}){
 const disposition=options.filename?`${options.download?'attachment':'inline'}; filename*=UTF-8''${encodeURIComponent(options.filename)}`:undefined;
 return getSignedUrl(client(),new GetObjectCommand({Bucket:process.env.S3_BUCKET,Key:key,...(disposition?{ResponseContentDisposition:disposition}:{})}),{expiresIn:options.expiresIn??3600});
}
export async function courseMediaInfo(key:string){try{return await client().send(new HeadObjectCommand({Bucket:process.env.S3_BUCKET,Key:key}));}catch(e){if((e as {$metadata?:{httpStatusCode?:number}}).$metadata?.httpStatusCode===404)return undefined;throw e;}}
export async function courseMediaExists(key:string){return !!await courseMediaInfo(key);}
export async function courseMediaStream(key:string,range?:string){return client().send(new GetObjectCommand({Bucket:process.env.S3_BUCKET,Key:key,...(range?{Range:range}:{})}));}
/** Compressed source cache is streamed; long PCM never passes through this cache. */
export async function putCourseMediaFile(key:string,path:string,mime:string,metadata?:Record<string,string>){const {createReadStream}=await import('node:fs');const {stat}=await import('node:fs/promises');const size=(await stat(path)).size;const workspace=key.split('/')[1];if(!/^[a-f0-9-]{36}$/.test(workspace??''))throw Error('invalid_media_key');await getPostgresServerRuntime().withTenant({learnerId:randomUUID()},async tx=>{await tx.query('SELECT lock_learning_data_media_v1($1)',[workspace]);await client().send(new PutObjectCommand({Bucket:process.env.S3_BUCKET,Key:key,Body:createReadStream(path),ContentLength:size,ContentType:mime,...(metadata?{Metadata:metadata}:{})}),{abortSignal:AbortSignal.timeout(120000)});});}
export async function getCourseMediaFile(key:string,path:string,parentSignal?:AbortSignal){
 const {createWriteStream}=await import('node:fs');const {pipeline}=await import('node:stream/promises');const {Transform}=await import('node:stream');
 const signal=AbortSignal.any([AbortSignal.timeout(180000),...(parentSignal?[parentSignal]:[])]);
 const response=await client().send(new GetObjectCommand({Bucket:process.env.S3_BUCKET,Key:key}),{abortSignal:signal});
 if(!response.Body)throw Error('media_not_found');
 const body=response.Body as import('node:stream').Readable,limit=512*1024*1024;let size=0;
 if((response.ContentLength??0)>limit){body.destroy();throw Error('source_size_exceeded');}
 await pipeline(body,new Transform({transform(chunk:Buffer,_enc,cb){size+=chunk.length;cb(size>limit?Error('source_size_exceeded'):null,chunk);}}),createWriteStream(path,{flags:'wx',mode:0o600}),{signal});
 if(!size)throw Error('source_empty');
}
