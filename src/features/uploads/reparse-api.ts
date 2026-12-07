import type {CurrentIdentity} from '../auth/current-identity';
export function createReparseHandler(input:{enabled:boolean;identity?:{resolve(request:Request):Promise<CurrentIdentity>};reparse?:(learnerId:string,assetId:string,key:string)=>Promise<{jobId:string;documentVersionId:string}>}){
 return async(request:Request,assetId:string)=>{
  const error=(status:number,message:string)=>Response.json({error:{message}},{status});
  if(!input.enabled)return error(404,'资料解析服务暂未开放。');
  const key=request.headers.get('idempotency-key')?.trim();
  if(!key||key.length>160||!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(assetId))return error(400,'重新解析请求无效。');
  if(!input.identity||!input.reparse)throw Error('reparse_dependencies_unavailable');
  const actor=await input.identity.resolve(request);
  let response:Response;
  try{
   const result=await input.reparse(actor.learnerId,assetId,key);
   response=Response.json({data:{job_id:result.jobId,document_version_id:result.documentVersionId}},{status:202});
  }catch(cause){
   const code=cause instanceof Error?cause.message:'';
   response=code.includes('reparse_not_found')?error(404,'原文件不存在或你没有编辑权限。'):
    code.includes('reparse_source_expired')?error(410,'原文件保留期已结束，请重新上传；已有题目与作答仍会保留。'):
    code.includes('reparse_source_not_clean')?error(409,'原文件校验未通过，请更换文件。'):
    code.includes('reparse_not_failed')?error(409,'该资料已完成解析，无需重新解析。'):
    error(503,'重新解析暂时无法启动，请稍后重试。');
  }
  if(actor.kind==='guest')response.headers.append('set-cookie',actor.setCookie);
  return response;
 };
}
