import {isJobWaitingForCapacity} from '../capacity/job-status';
export type ProcessingStatus={state:'processing'|'ready'|'partial'|'failed';message:string;nextJobId?:string;waiting?:boolean;errorCode?:string;firstUsefulPages?:number};
export function processingState(job:{type:string;state:string;error_code?:string;progress?:{messageCode?:string;message_code?:string};checkpoint?:Record<string,unknown>}):ProcessingStatus{
  if(isJobWaitingForCapacity(job.state,job.progress))return {state:'processing',waiting:true,message:'当前繁忙，任务已排队，空闲后自动继续'};
  if(job.state==='queued')return {state:'processing',waiting:true,message:'正在准备'};
  if(job.state==='cancel_requested')return {state:'processing',waiting:true,message:'正在取消处理…'};
  if(['failed','dead_lettered','cancelled'].includes(job.state)){
    const reasons:Record<string,string>={
      energy_insufficient:'体力不足，原文件和已有成果已保留。请补充体力后重试。',
      energy_confirmation_required:'实际用量超过预估，原文件已保留。请点击首页体力条，补充并继续。',
      account_banned:'此账号已被停用，请联系管理员。',
      ocr_auth_failed:'文档解析服务认证失败，需要维护人员检查配置，重复上传无法解决。',
      ocr_quota_exhausted:'文档解析额度已用尽，请联系维护人员后再试。',
      ocr_file_rejected:'这份文件无法解析。请确认文件未加密、未损坏，或改用 PDF / Word / PPT / 图片后重试。',
      ocr_page_limit:'资料页数超过当前上限，请按章节分开上传。',
      ocr_partial:'解析服务只返回了部分结果，请稍后重试。',
      ocr_unavailable:'文档解析服务暂时不可用，请稍后重试。',
      ocr_not_configured:'这份资料需要图文识别，但当前环境尚未配置识别服务。原文件已保留，请联系维护人员。',
      document_service_unavailable:'文档解析服务暂时不可用，请稍后重试。',
      document_parse_recovery_unconfirmed:'资料未完整读取，原文件和已有内容已保留。',
      ocr_output_invalid:'解析结果不完整，暂时无法保存，请重试。',
      ocr_recognition_unreliable:'资料中的文字或公式未能可靠识别，已暂停出题。请换用更清晰的图片或 PDF，或核对原文后重新导入。',
      parse_budget_exceeded:'今日文档解析额度已用完，请明天再试或联系维护人员。',
      parse_disabled:'文档解析已暂停，请稍后重试或联系维护人员。',
      parse_not_configured:'文档解析尚未配置计费与限额，请联系维护人员。',
      document_format_unsupported:'当前环境暂不支持解析这种文件格式。可先上传文字笔记、Word 或 PPT，或转换文件后重试。',
      markitdown_unavailable:'本地快速解析暂时不可用，正在改用备用解析。若仍失败请稍后重试。',
      markitdown_output_invalid:'快速解析结果不完整，请稍后重试。',
      asr_consent_required:'录音转写需要全站 AI 授权，请授权后重新上传。',
      video_no_audio:'视频中没有音轨，无法转写。请上传包含声音的视频。',
      video_invalid:'无法读取视频文件，请检查文件是否完整。',
      video_size_exceeded:'视频超过 512 MB 上限，请压缩后重试。',
      audio_duration_exceeded:'音视频超过 60 分钟上限，请分段上传。',
      audio_conversion_failed:'视频音轨提取失败，原文件已保留，可以重试。',
      audio_conversion_timeout:'音轨提取超时，原文件已保留，可以重试。',
      audio_parser_unavailable:'这份录音需要语音识别，但当前环境尚未配置转写服务。原文件已保留，请联系维护人员。',
      question_generation_unavailable:'当前环境尚未配置出题模型，原资料已保留。配置后可重新生成练习。',
      unsupported_job_type:'出题服务未就绪，任务尚未开始生成。原资料已保留。',
      asr_no_speech:'未识别到语音，请检查音轨是否静音或仅包含背景音。',
      asr_timeout:'语音转写超时，已完成的分段会保留，请重试。',
      asr_connection_failed:'暂时无法连接语音转写服务，请稍后重试。',
      audio_parse_failed:'录音转写未完成，请检查录音是否清晰、格式是否有效，再重新上传。',
    };
    return {state:'failed',errorCode:job.error_code,message:job.state==='cancelled'?'处理已取消。':reasons[job.error_code??'']??'资料处理失败，请稍后重试或更换文件。'};
  }
  if(job.type==='file.scan'&&job.state==='succeeded'){
    const nextJobId=job.checkpoint?.nextJobId;
    return typeof nextJobId==='string'&&nextJobId?{state:'processing',message:'正在读取资料…',nextJobId}:{state:'failed',message:'暂时无法读取进度，请重试。'};
  }
  if(job.type==='document.parse'&&job.state==='succeeded')return {state:'ready',message:'资料已就绪，可以生成题目或闪卡。'};
  if(job.type==='document.parse'&&job.state==='partially_succeeded')return {state:'partial',message:'仅部分资料处理成功，请核对已识别内容。'};
  const firstUsefulPages=Number(job.checkpoint?.firstUsefulPages);
  if(job.type==='document.parse'&&Number.isInteger(firstUsefulPages)&&firstUsefulPages>=1){
    return {state:'processing',firstUsefulPages,message:`已读出前 ${firstUsefulPages} 页，其余页面继续解析…`};
  }
  return {state:'processing',message:job.type==='file.scan'?'正在校验文件完整性…':'正在解析资料…'};
}

// Reserve the first 10% for file integrity verification; parsing owns the remaining stage range.
export function processingPercent(job:{type:string;state:string;progress?:{percent?:number}}):number{
  if(job.type==='document.parse'&&job.state==='succeeded')return 100;
  const raw=job.progress?.percent;
  const percent=typeof raw==='number'&&Number.isFinite(raw)?Math.min(100,Math.max(0,raw)):0;
  return job.type==='file.scan'?Math.round(percent/10):Math.min(99,Math.round(10+percent*.9));
}

/** Estimated movement inside a verified stage, never evidence of completed work. */
export function estimateProcessingPercent(observed:number,seconds:number):number{
  const ceiling=observed<19?18:observed<91?90:99;
  const base=Math.min(99,Math.max(0,observed));
  const duration=observed<19?40:observed<91?100:35;
  return Math.min(99,Math.round((base+(Math.max(base,ceiling)-base)*(1-Math.exp(-Math.max(0,seconds)/duration)))*10)/10);
}
