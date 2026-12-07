import {validOcrReviewOrigin} from './policy';
import {assertCapacityAvailable,capacityResponse} from '@/features/capacity/server';
import {v7 as uuidv7} from 'uuid';
import {parseJobEnvelope} from '@sushua/job-contracts';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getJobDispatcherServer} from '@/features/jobs/dispatcher-server';
import {createS3SourceObjectReader} from '@/features/storage/s3-source-object-reader';
import {s3EndpointConfig} from '@/features/storage/endpoint-config';
import type {DocumentIrDocument} from '../document-ir';
import {readOcrObject} from './object';
export async function ocrReviewResponse(request:Request,version:string,pageText:string){
 const fail=(status:number,message:string)=>Response.json({error:{message}},{status,headers:{'cache-control':'no-store'}});
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(version)||!/^\d{1,5}$/.test(pageText)||Number(pageText)<1||Number(pageText)>10000)return fail(400,'页面无效。');
 if(request.method==='POST'&&(!validOcrReviewOrigin(request,process.env.APP_URL)))return fail(403,'请在本站发起增强识别。');
 const identity=await getCurrentIdentityServer().resolve(request);let response:Response;
 try{
  const db=getPostgresServerRuntime(),page=Number(pageText);
  if(request.method==='POST'){
   await assertCapacityAvailable();
   const j=await db.withTenant({learnerId:identity.learnerId},async tx=>(await tx.query<{data:Record<string,unknown>}>('SELECT request_document_ocr_review_v1($1,$2,$3) AS data',[version,page,uuidv7()])).rows[0].data);
   const envelope=parseJobEnvelope({schemaVersion:j.schema_version,id:j.id,type:j.type,workspaceId:j.workspace_id,learnerId:j.learner_id,resourceId:j.resource_id,idempotencyKey:j.idempotency_key,traceId:j.trace_id,requestedAt:new Date(String(j.requested_at)).toISOString(),priority:j.priority,budget:j.budget});
   if(j.state==='queued')await getJobDispatcherServer().dispatch(envelope);
  }
  const data=await db.withTenant({learnerId:identity.learnerId},async tx=>(await tx.query<{data:Record<string,unknown>}>('SELECT read_document_ocr_review_v1($1,$2) AS data',[version,page])).rows[0].data);
  const result=data.result as {irObjectKey?:string}|null;let markdown:string|undefined;
  if(data.state==='settled'&&result?.irObjectKey){
   const reader=createS3SourceObjectReader({bucket:process.env.S3_BUCKET!,clientConfig:{region:process.env.S3_REGION,...s3EndpointConfig(process.env),credentials:{accessKeyId:process.env.S3_ACCESS_KEY_ID!,secretAccessKey:process.env.S3_SECRET_ACCESS_KEY!}}});
   const ir=JSON.parse((await readOcrObject(reader,result.irObjectKey,AbortSignal.timeout(15000),16*1024*1024)).toString()) as DocumentIrDocument;
   markdown=ir.document.pages.flatMap(p=>p.blocks.map(block=>block.markdown??block.text??'')).join('\n\n');
  }
  const {result:_,...safe}=data;void _;
  response=Response.json({data:{...safe,...(markdown?{markdown}:{})}},{headers:{'cache-control':'no-store'}});
 }catch(error){const code=error instanceof Error?error.message:'';
  response=capacityResponse(error)??(/submission_unknown/.test(code)?fail(409,'上次提交结果待核实，已暂停重复调用。'):/not_found/.test(code)?fail(404,'该页面不存在或没有权限。'):/expired/.test(code)?fail(410,'原文件已到保留期限，无法增强识别。'):/disabled/.test(code)?fail(409,'增强识别暂未开启。'):/unsupported/.test(code)?fail(400,'当前格式暂不支持逐页增强识别。'):/banned/.test(code)?fail(403,'当前账号无法使用此功能。'):fail(503,'增强识别暂时不可用，请稍后重试。'));
 }
 if(identity.kind==='guest')response.headers.append('set-cookie',identity.setCookie);return response;
}
