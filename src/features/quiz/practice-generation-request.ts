import {isGenerationDifficulty,type GenerationDifficulty} from '../generation/difficulty';
import {isQuestionMode,type QuestionMode} from '../learning/question-mode';

export type PracticeGenerationSettings={count:number;difficulty?:GenerationDifficulty;questionMode?:QuestionMode};
type Request={key:string;settings:PracticeGenerationSettings};
type Storage=Pick<globalThis.Storage,'getItem'|'setItem'|'removeItem'>;

export function preparePracticeRequest(storage:Storage,name:string,settings:PracticeGenerationSettings):Request{
 const previous=storage.getItem(name),key=previous??crypto.randomUUID(),saved=storage.getItem(`${name}:settings`);
 let frozen:PracticeGenerationSettings=previous?{count:10}:settings;
 if(previous&&saved){
  let value;
  try{value=JSON.parse(saved);}catch{throw Error('上次生成设置暂时无法恢复，请保留记录后重试。');}
  if(value?.key!==previous||!valid(value.settings))throw Error('上次生成设置暂时无法恢复，请保留记录后重试。');
  frozen=value.settings;
 }
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(key)||!valid(frozen))throw Error('生成设置无效，请重新调整。');
 storage.setItem(`${name}:settings`,JSON.stringify({key,settings:frozen}));
 storage.setItem(name,key);
 return {key,settings:frozen};
}
export function retirePracticeRequest(storage:Storage,name:string){storage.removeItem(name);storage.removeItem(`${name}:settings`);}
function valid(value:unknown):value is PracticeGenerationSettings{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const settings=value as Record<string,unknown>;
 return Object.keys(settings).every(key=>['count','difficulty','questionMode'].includes(key))&&Number.isInteger(settings.count)&&Number(settings.count)>=1&&Number(settings.count)<=50&&(settings.difficulty===undefined||isGenerationDifficulty(settings.difficulty))&&(settings.questionMode===undefined||isQuestionMode(settings.questionMode));
}
