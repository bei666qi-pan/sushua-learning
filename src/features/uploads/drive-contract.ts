import type {UploadPreparationSettings} from './upload-purpose';
import {isGenerationIntent,isValidCustomCount} from '../learning/generation-intent';
import {isQuestionMode} from '../learning/question-mode';
import {GENERATION_STRATEGIES} from '../learning/generation-strategy';
import {DEFAULT_NOTE_SETTINGS,parseNoteSettings} from '../courses/progressive-model';
import {isLocale} from '@/i18n/locale';
import {isAudioSourceLanguage} from '@/features/audio/source-language';
export type DriveFileView={id:string;name:string;size:number;folder:boolean;unavailable?:string;unknownSize?:boolean};
export type DriveDirectoryView={snapshotId:string;title:string;entries:DriveFileView[];hasMore:boolean};
export type DriveImportView={id:string;workspaceId:string;name:string;state:string;error:string|null;documentVersionId:string|null;parseStatus?:string;assetId?:string;sessionId?:string;sessionState?:string;readySections?:number;preparation?:import('../learning/preparation').PreparationView};
export type DriveSubmission={snapshotId:string;fileIds:string[];workspaceId:string;settings:UploadPreparationSettings;enhancedRecognition?:boolean};
export function driveSettings(value:unknown):UploadPreparationSettings{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_learning_request');const b=value as UploadPreparationSettings;
 if(!['material','questions'].includes(b.documentKind)||b.difficulty!==undefined&&![1,3,5].includes(b.difficulty)||b.intent!==undefined&&!isGenerationIntent(b.intent)||b.strategy!==undefined&&!GENERATION_STRATEGIES.includes(b.strategy)||b.questionMode!==undefined&&!isQuestionMode(b.questionMode)||b.generateNotes!==undefined&&typeof b.generateNotes!=='boolean'||b.generateQuestions!==undefined&&typeof b.generateQuestions!=='boolean')throw Error('invalid_learning_request');
 if(b.documentKind==='material'&&b.generateQuestions!==false&&b.intent==='count'&&!isValidCustomCount(b.count))throw Error('invalid_learning_count');
 if(b.documentKind==='material'&&b.generateQuestions===false&&b.generateNotes!==true)throw Error('invalid_learning_outputs');
 if(b.outputLocale!==undefined&&!isLocale(b.outputLocale)||b.audioSourceLanguage!==undefined&&!isAudioSourceLanguage(b.audioSourceLanguage))throw Error('invalid_learning_request');
 return {documentKind:b.documentKind,difficulty:b.difficulty??3,intent:b.documentKind==='questions'?'coverage':b.intent??'round',strategy:b.strategy??'coverage',questionMode:b.questionMode??'auto',...(b.intent==='count'?{count:b.count}:{}),generateNotes:b.generateNotes===true,generateQuestions:b.generateQuestions!==false,noteSettings:b.noteSettings?parseNoteSettings(b.noteSettings):DEFAULT_NOTE_SETTINGS,...(b.outputLocale?{outputLocale:b.outputLocale}:{}),...(b.audioSourceLanguage?{audioSourceLanguage:b.audioSourceLanguage}:{})};
}
export function driveSubmissionContent(input:DriveSubmission){
 return JSON.stringify([input.workspaceId,input.snapshotId,[...new Set(input.fileIds)].sort(),driveSettings(input.settings),input.enhancedRecognition===true]);
}
export const driveMessages:Record<string,string>={
 drive_code_required:'请输入分享提取码。',
 drive_access_denied:'此分享需要网盘授权，或分享者尚未开放访问。',
 drive_login_session_expired:'登录页面已过期，请重新打开。',
 drive_account_changed:'连接的网盘账号已变化，请重新读取分享并选择文件。',
 drive_disabled:'网盘导入暂未开放，请下载文件后上传。',login_required:'会话已失效，请刷新页面后继续。',drive_login_expired:'网盘连接已失效，请重新连接。',drive_login_unavailable:'暂时无法连接网盘，请稍后重试。',drive_qr_expired:'二维码已过期，请刷新后扫码。',drive_login_polling:'请稍候再检查登录状态。',drive_unavailable:'网盘暂时无法读取，请重试或打开原分享。',drive_rate_limited:'网盘请求较多，请稍后再试。',drive_code_invalid:'提取码不正确，请检查后重试。',drive_share_expired:'分享已失效或无法访问，请联系分享者更新链接。',drive_restricted:'网盘暂不允许下载此文件，请在原网盘检查下载条件。',drive_capacity_exceeded:'网盘空间不足，请清理空间后重试。',drive_snapshot_expired:'目录已过期，请重新读取分享。',drive_selection_changed:'文件已发生变化，请重新读取目录并选择。',invalid_drive_share:'请检查分享链接和提取码。',invalid_request:'请重新选择文件后提交。',not_found:'未找到此导入记录。',idempotency_conflict:'这次提交的内容已变化，请重新选择后导入。',invalid_learning_request:'请检查整理设置。',invalid_learning_count:'请输入 1–100 的整数。',invalid_learning_outputs:'请选择至少一项生成内容。',source_size_exceeded:'文件超过大小限制，请拆分后上传。',storage_write_failed:'文件保存未完成，请重试。',drive_transfer_pending:'网盘转存尚未确认，请稍后重试。',ai_consent_required:'请先确认资料整理授权。',site_ai_consent_required:'请先确认资料整理授权。',learner_changed:'账号已变化，请回到原账号继续。',drive_not_configured:'网盘导入服务尚未配置。',
};
