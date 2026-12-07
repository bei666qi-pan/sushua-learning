import {QUESTION_MODE_OPTIONS,type QuestionMode} from './question-mode';
import {ADAPTIVE_COUNT_MIN} from './adaptive-count';
import {GENERATION_STRATEGY_OPTIONS,resolveGenerationStrategy,type GenerationStrategy} from './generation-strategy';

export const GENERATION_INTENTS=['round','count','coverage'] as const;
export type GenerationIntent=typeof GENERATION_INTENTS[number];
/** 自适应题量下限；与 ECU 区间下沿对齐。`intent=coverage` 仅原题全量作答保留，上传页不再展示。 */
export const ROUND_TARGET_COUNT=ADAPTIVE_COUNT_MIN;
/** 自定义题量 API 硬上限（intent=count）；不套 3–40。 */
export const COUNT_MAX=100;
export const CUSTOM_COUNT_ERROR='请输入 1–100 的整数。';
export function isValidCustomCount(count:unknown):count is number{return typeof count==='number'&&Number.isSafeInteger(count)&&count>=1&&count<=COUNT_MAX;}
export const COUNT_PRESETS=[10,20,40,100] as const;
/** 上传页题量：自适应（round）或自定义（count）。coverage 不是题量选项。 */
export const QUANTITY_OPTIONS=[
 {value:'round' as const,label:'自适应',description:'解析完成后再按有效内容量出 3–40 道（默认）。'},
 {value:'count' as const,label:'自定义',description:'按你选定的数量出题，不受 3–40 限制，上限 100 道。'},
];
export function isGenerationIntent(value:unknown):value is GenerationIntent{
 return value==='round'||value==='count'||value==='coverage';
}
export function requestedCount(intent:GenerationIntent,count?:unknown){
 if(intent!=='count')return undefined;
 if(!isValidCustomCount(count))throw Error('invalid_learning_count');
 return count;
}
export function generationOverview(strategy:GenerationStrategy|undefined,intent:GenerationIntent,count:number|undefined,difficulty:1|3|5,questionMode?:QuestionMode,translate?:(text:string,values?:Record<string,string|number>)=>string){
 const strategyLabel=GENERATION_STRATEGY_OPTIONS.find(option=>option.value===resolveGenerationStrategy(strategy))?.label??'均匀覆盖';
 const quantity=intent==='count'?(isValidCustomCount(count)?`${count} 道`:'请输入 1–100 道'):'自适应';
 const t=translate??((text:string)=>text);
 const quantityText=intent==='count'&&isValidCustomCount(count)&&translate?translate('{v0} 道',{v0:count}):t(quantity);
 return [questionMode?t(QUESTION_MODE_OPTIONS.find(option=>option.value===questionMode)?.label??'自动'):undefined,t(strategyLabel),quantityText,t(difficulty===1?'基础':difficulty===5?'进阶':'适中')].filter(Boolean).join(' · ');
}
