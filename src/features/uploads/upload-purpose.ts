import type {AudioSourceLanguage} from '@/features/audio/source-language';
import type {Locale} from '@/i18n/locale';
import type {NoteSettings} from '../courses/progressive-model';
import type {QuestionMode} from '../learning/question-mode';
import type {GenerationDifficulty} from '../generation/difficulty';
import type {GenerationIntent} from '../learning/generation-intent';
import type {GenerationStrategy} from '../learning/generation-strategy';
export type UploadPurpose='material'|'questions';
export type UploadPreparationSettings={outputLocale?:Locale;audioSourceLanguage?:AudioSourceLanguage;documentKind:UploadPurpose;generateQuestions?:boolean;generateNotes?:boolean;noteSettings?:NoteSettings;difficulty?:GenerationDifficulty;intent?:GenerationIntent;count?:number;strategy?:GenerationStrategy;questionMode?:QuestionMode};
export const UPLOAD_PURPOSES={
 material:{title:'资料解析',description:'根据知识内容生成新题',action:'上传资料',uploadMode:'study_material'},
 questions:{title:'原题题库',description:'提取文件中已有的题目',action:'上传原题',uploadMode:'question_bank'},
} as const;
export function isUploadPurpose(value:unknown):value is UploadPurpose{return value==='material'||value==='questions';}
export function resolveUploadPurpose(value:unknown,manualMode?:unknown):UploadPurpose{
 return isUploadPurpose(value)?value:manualMode==='question_bank'?'questions':'material';
}
export function uploadPurposeHref(purpose:UploadPurpose){return `/upload?mode=${purpose}`;}
