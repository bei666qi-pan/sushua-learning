import {detectQuestionText} from './question-detection';
export function createQuestionDetectionHandler(input:{authorize:()=>Promise<void>;ai:(text:string)=>Promise<string|null>}){
 return async(request:Request)=>{
  const error=(status:number,message:string)=>Response.json({error:message},{status});
  try{await input.authorize();}catch(cause){return error(cause instanceof Error&&cause.message==='ai_consent_required'?403:503,'暂时无法进行 AI 原题识别，请确认授权后重试。');}
  let text:string;
  let offset=0;
  const filename='';
  try{
   if(request.headers.get('content-type')?.includes('multipart/form-data'))return error(400,'请先完成文档解析后再识别原题。');
   const body=await request.json();
   if(typeof body.text!=='string')return error(400,'缺少原文');
   text=body.text;offset=body.offset??0;
   if(!Number.isSafeInteger(offset)||offset!==0||offset>=text.length)return error(400,'识别位置无效，请重新上传。');
   if(!text.trim()||text.length>500000)return error(400,'原文为空或超过 50 万字，请拆分文件后重试。');
  }catch{
   return error(400,'未能读取原文，请重试或使用文字版本。');
  }
  return Response.json({...await detectQuestionText(text,input.ai,offset),filename},{headers:{'cache-control':'no-store'}});
 };
}
