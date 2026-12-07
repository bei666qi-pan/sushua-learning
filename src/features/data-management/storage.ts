import {removeMediaSourceCache} from '../courses/media-source-cache';
import {createS3Client} from '../storage/s3-client';
import {s3EndpointConfig} from '../storage/endpoint-config';
import {ListObjectsV2Command,DeleteObjectsCommand,PutObjectCommand,GetObjectCommand,ListMultipartUploadsCommand,AbortMultipartUploadCommand} from '@aws-sdk/client-s3';
import {validId} from './model';
export function dataStorage(){
 const client=createS3Client({region:process.env.S3_REGION,...s3EndpointConfig(process.env),credentials:{accessKeyId:process.env.S3_ACCESS_KEY_ID??'',secretAccessKey:process.env.S3_SECRET_ACCESS_KEY??''},requestChecksumCalculation:'WHEN_REQUIRED'});
 const Bucket=process.env.S3_BUCKET;
 async function remove(keys:string[]){if(!keys.length)return;const result=await client.send(new DeleteObjectsCommand({Bucket,Delete:{Objects:keys.map(Key=>({Key})),Quiet:true}}),{abortSignal:AbortSignal.timeout(30000)});if(result.Errors?.length)throw Error('storage_cleanup_failed');}
 const storage={
  async write(key:string,bytes:Uint8Array){await client.send(new PutObjectCommand({Bucket,Key:key,Body:bytes,ContentType:'application/zip'}),{abortSignal:AbortSignal.timeout(30000)});},
  async read(key:string){const response=await client.send(new GetObjectCommand({Bucket,Key:key}),{abortSignal:AbortSignal.timeout(30000)});if(!response.Body)throw Error('export_unavailable');return response.Body.transformToByteArray();},
  remove,
  async removePrefix(Prefix:string){
   if(!/^(?:tenant|course-media|course-recordings)\/[a-f0-9-]{36}\/(?:[a-f0-9-]{36}\/)?$/.test(Prefix))throw Error('invalid_storage_prefix');
   if(Prefix.startsWith('course-media/'))await removeMediaSourceCache(Prefix);
    // Abort pending uploads before sweeping committed objects. Paging never assumes 1,000 is the full set.
    let KeyMarker:string|undefined,UploadIdMarker:string|undefined;
    do{const r=await client.send(new ListMultipartUploadsCommand({Bucket,Prefix,KeyMarker,UploadIdMarker}),{abortSignal:AbortSignal.timeout(30000)});
     for(const u of r.Uploads??[]){if(!u.Key?.startsWith(Prefix)||!u.UploadId)throw Error('storage_cleanup_failed');await client.send(new AbortMultipartUploadCommand({Bucket,Key:u.Key,UploadId:u.UploadId}),{abortSignal:AbortSignal.timeout(30000)});}
     if(r.IsTruncated){if(!r.NextKeyMarker||r.NextKeyMarker===KeyMarker&&r.NextUploadIdMarker===UploadIdMarker)throw Error('storage_cleanup_failed');KeyMarker=r.NextKeyMarker;UploadIdMarker=r.NextUploadIdMarker;}else KeyMarker=undefined;
    }while(KeyMarker);
    let ContinuationToken:string|undefined;
    do{const r=await client.send(new ListObjectsV2Command({Bucket,Prefix,ContinuationToken}),{abortSignal:AbortSignal.timeout(30000)});
     const keys=(r.Contents??[]).map(o=>o.Key);if(keys.some(k=>!k?.startsWith(Prefix)))throw Error('storage_cleanup_failed');await remove(keys as string[]);
     if(r.IsTruncated){if(!r.NextContinuationToken||r.NextContinuationToken===ContinuationToken)throw Error('storage_cleanup_failed');ContinuationToken=r.NextContinuationToken;}else ContinuationToken=undefined;
    }while(ContinuationToken);
  },
  async removeCourse(id:string){if(!validId(id))throw Error('invalid_workspace');for(const prefix of [`tenant/${id}/`,`course-media/${id}/`,`course-recordings/${id}/`])await storage.removePrefix(prefix);},
 };return storage;
}
