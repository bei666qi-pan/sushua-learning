import {createS3Client} from './s3-client';
import {DeleteObjectsCommand,ListObjectsV2Command,type S3ClientConfig} from '@aws-sdk/client-s3';
type Transport={send(command:unknown):Promise<Record<string,unknown>>};
export function createSourceRetentionStorage(input:{bucket:string;client?:Transport;clientConfig?:S3ClientConfig}){
 const client=input.client??createS3Client({...input.clientConfig,requestChecksumCalculation:'WHEN_REQUIRED'});
 const uuid='[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
 const source=new RegExp(`^(tenant/${uuid}/${uuid}/${uuid}/)source/[A-Za-z0-9._-]+$`);
 async function remove(keys:string[]){if(!keys.length)return;const result=await client.send(new DeleteObjectsCommand({Bucket:input.bucket,Delete:{Quiet:true,Objects:keys.map(Key=>({Key}))}}));if(Array.isArray(result.Errors)&&result.Errors.length)throw Error('source_retention_storage_failed');}
 return {async removeTemporarySources(key:string){
  const match=source.exec(key);if(!match)throw Error('invalid_retention_source');
  await remove([key]);
  // Converted IR, page evidence and extracted source blocks are learning resources.
  // Only conversion/ASR recovery checkpoints share the original's expiry.
  for(const suffix of ['conversion/','asr/']){
   const prefix=match[1]+suffix;let token:string|undefined;
   do{const result=await client.send(new ListObjectsV2Command({Bucket:input.bucket,Prefix:prefix,MaxKeys:1000,ContinuationToken:token}));
    const entries=(result.Contents??[]) as Array<{Key?:unknown}>;
    if(!Array.isArray(entries)||entries.length>1000||entries.some(x=>typeof x.Key!=='string'||!x.Key.startsWith(prefix)))throw Error('source_retention_storage_failed');
    await remove(entries.map(x=>x.Key as string));
    if(result.IsTruncated===true){if(typeof result.NextContinuationToken!=='string'||!result.NextContinuationToken||result.NextContinuationToken===token)throw Error('source_retention_storage_failed');token=result.NextContinuationToken;}else token=undefined;
   }while(token);
  }
 }};
}
