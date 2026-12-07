export type GenerationDifficulty=1|3|5;
export const DIFFICULTIES=[{value:1,label:'基础',description:'记住概念，打牢基础'},{value:3,label:'适中',description:'理解原理，学会应用'},{value:5,label:'进阶',description:'比较分析，举一反三'}] as const;
export function isGenerationDifficulty(value:unknown):value is GenerationDifficulty{return value===1||value===3||value===5;}
export function difficultyInput(value?:GenerationDifficulty){
 if(value===undefined)return {};
 if(!isGenerationDifficulty(value))throw Error('invalid_generation_difficulty');
 const instructions={1:'基础难度：识记和辨认单个核心概念，答案能从原文直接定位，不设置复杂推理或绕弯表达。',3:'适中难度：理解原理、解释原因或进行一步应用，避免只照抄定义，问题清晰具体。',5:'进阶难度：围绕一个核心知识点设计比较分析、因果推理或情境迁移，要求举一反三；难度来自理解深度，不来自生僻表述。'};
 return {difficulty:value,difficulty_instruction:instructions[value]+'严格限制在所给资料支持的范围内，不引入资料外事实。题目输出的 difficulty 必须与选定数值一致；闪卡仍保持一张卡一个知识点、答案简洁。'};
}
