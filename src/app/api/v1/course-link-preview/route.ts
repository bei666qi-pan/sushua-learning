import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {previewImportLearningLink} from '@/features/courses/link-preview';
import {readCourseBody} from '@/features/courses/request-body';

 async function postInLanguage(request:Request){
 const origin=new URL(process.env.APP_URL??request.url).origin;
 if(request.headers.get('origin')!==origin)return Response.json({error:{message:'请从速刷页面操作'}},{status:403});
 let cookie:string|undefined;
 try{
  const identity=await getCurrentIdentityServer().resolve(request);
  if(identity.kind==='guest')cookie=identity.setCookie;
  const raw=await readCourseBody(request,10000);
  const data=await previewImportLearningLink(JSON.parse(raw.toString('utf8')).url,request.signal);
  const response=Response.json({data});response.headers.set('cache-control','private, no-store');
  if(cookie)response.headers.set('set-cookie',cookie);
  return response;
 }catch(error){
  const reason=error instanceof SyntaxError?'invalid_source_url':error instanceof Error?error.message:'';
  const messages:Record<string,string>={
   invalid_drive_share:'网盘分享链接或提取码有误，请检查后再试。',
   invalid_source_url:'请输入完整的公开网页或视频链接，检查后再试。',
   source_type_unsupported:'暂不支持该视频链接，请上传文件或粘贴文字。',
   bilibili_collection_unsupported:'暂不支持 B 站合集或收藏夹，请粘贴单个视频或多分集视频链接。',
   youtube_collection_unsupported:'请粘贴单个 YouTube 视频链接。',
   source_unavailable:'无法访问该视频，请检查是否公开，或换用可访问的链接。',
   source_redirects_exceeded:'链接跳转次数过多，请粘贴最终的公开页面地址。',
   source_size_exceeded:'课程目录过大，请选择单个视频或改为上传文件。',
  };
  const code=messages[reason]?reason:'preview_unavailable';
  const response=Response.json({error:{code,message:messages[code]??'暂时无法识别链接，请稍后重试。'}},{status:code==='invalid_drive_share'||code==='invalid_source_url'||code==='source_type_unsupported'||code==='bilibili_collection_unsupported'||code==='youtube_collection_unsupported'||code==='source_redirects_exceeded'?400:code==='source_size_exceeded'?413:503});
  if(cookie)response.headers.set('set-cookie',cookie);
  return response;
 }
}

export const POST = withRequestLanguage(postInLanguage);
