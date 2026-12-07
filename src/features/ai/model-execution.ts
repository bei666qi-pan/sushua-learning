export type ModelExecutionOptions={thinking:'default'|'enabled'|'disabled';effort:'low'|'high'|'max'};
export function parseModelExecutionOptions(value:unknown):ModelExecutionOptions|undefined{
 if(value===undefined||value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===0)return undefined;
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_model_execution');
 const v=value as Record<string,unknown>;
 if(Object.keys(v).sort().join(',')!=='effort,thinking'||!['default','enabled','disabled'].includes(String(v.thinking))||!['low','high','max'].includes(String(v.effort)))throw Error('invalid_model_execution');
 return {...v} as ModelExecutionOptions;
}
export function validModelExecutionUpdate(value:Record<string,unknown>){
 return Object.keys(value).sort().join(',')==='effort,maxOutputTokens,model,provider,taskType,thinking,version'
  &&['mimo','minimax','volcano'].includes(String(value.provider))&&typeof value.model==='string'&&/^[a-zA-Z0-9_.:/-]{1,240}$/.test(value.model)
  &&['question.generate','question.validate','flashcards.generate','explanation.generate'].includes(String(value.taskType))
  &&Number.isInteger(value.maxOutputTokens)&&Number(value.maxOutputTokens)>=256&&Number(value.maxOutputTokens)<=131072
  &&Number.isSafeInteger(value.version)&&Number(value.version)>=0
  &&!!parseModelExecutionOptions({thinking:value.thinking,effort:value.effort});
}
