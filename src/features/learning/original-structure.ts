/** Answer agreement cannot establish that the source was split correctly. */
export function originalStructureIssue(rubric:unknown):string|null {
 if(!rubric||typeof rubric!=='object')return null;
 const value=rubric as {originalWarnings?:unknown;originalValidationIssue?:unknown};
 const warnings=Array.isArray(value.originalWarnings)?value.originalWarnings:[];
 const issue=warnings.find(warning=>typeof warning==='string'&&[
  'mixed_question_structure','duplicate_option_labels','nonconsecutive_option_labels','insufficient_options',
  'answer_without_options','answer_out_of_range','visual_context_required','embedded_visual_unavailable','material_context_missing','source_answer_conflict','visual_answer_required',
 ].includes(warning));
 return typeof issue==='string'?issue:typeof value.originalValidationIssue==='string'?value.originalValidationIssue:null;
}

/** These issues mean the learner cannot see the complete question in practice. */
export function unresolvedOriginalVisual(rubric:unknown):boolean{
 if(!rubric||typeof rubric!=='object')return false;
 const value=rubric as {originalWarnings?:unknown;originalValidationIssue?:unknown};
 return [value.originalValidationIssue,...(Array.isArray(value.originalWarnings)?value.originalWarnings:[])].some(issue=>
  issue==='embedded_visual_unavailable'||issue==='visual_context_required'||issue==='material_context_missing');
}
