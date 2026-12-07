/** Operational diagnostics stay in job history. Learner actions remain explicit. */
export function learningIssueMessage(message:string,code=''){
 const issue=code+' '+message;
 if(/energy_|quota|authentication|account_banned|体力|余额|额度不足|登录|账号|权限|未保存|保存失败|尚未同步|未全部同步/.test(issue))return message;
 if(/citation|grounding|invalid_output|provider|generation_uncertain|outcome_unknown|来源标注|引用.{0,12}(?:校验|检查)|词形|生成(?:的)?结果.{0,12}(?:确认|核对)|未通过.{0,12}(?:检查|校验|核对)|(?:这一|本次|本轮).{0,20}(?:未完成|失败)/i.test(issue))return '';
 return message;
}

export function isUncertainLearningIssue(message:string){
 return /generation_uncertain|optimization_uncertain|outcome_unknown|(?:结果|回执).{0,12}(?:尚未确认|待确认|待核对)/i.test(message);
}

export function isAiProcessNote(text:string){
 return text.length<1000&&/(?:原文|资料|转写|语音).*(?:词形.{0,8}(?:未|尚未|无法)确认|待核对).*(?:不作展开|不展开|不推导|不作推断|不做推断|词形.{0,8}(?:未|尚未|无法)确认)/s.test(text);
}
