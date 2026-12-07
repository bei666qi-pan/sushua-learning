/** User choice is frozen with each new preparation; retries keep the saved choice. */
export const QUESTION_MODES=['auto','objective','short_answer'] as const;
export type QuestionMode=typeof QUESTION_MODES[number];
export const QUESTION_MODE_OPTIONS=[{value:'auto',label:'自动'},{value:'objective',label:'客观题'},{value:'short_answer',label:'简答题'}] as const;
export function isQuestionMode(value:unknown):value is QuestionMode{return QUESTION_MODES.some(mode=>mode===value);}
export function resolveQuestionMode(value:unknown):QuestionMode{return isQuestionMode(value)?value:'auto';}
