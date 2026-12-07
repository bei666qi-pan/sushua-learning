/** Adapted from notebooklm-py _artifact/formatters.py at
 * 81b5ad87f39cca905818b43faf0f88e65e9206d0.
 * Copyright (c) 2026 Teng Lin. MIT; see notices/notebooklm-py-LICENSE.txt.
 * Pure serialization only: no NotebookLM/Google integration. Markdown output
 * is a downloadable document, not trusted HTML for direct DOM insertion.
 */
export type StudyCard={front:string;back:string};
export type StudyQuizQuestion={question:string;answerOptions:Array<{text:string;isCorrect:boolean}>;hint?:string};
export type StudyArtifact={type:'quiz';title:string;questions:StudyQuizQuestion[]}|{type:'flashcards';title:string;cards:StudyCard[]};
export function formatQuizMarkdown(title:string,questions:StudyQuizQuestion[]):string{
 const lines=[`# ${title}`,''];
 questions.forEach((question,index)=>{
  lines.push(`## Question ${index+1}`,question.question,'');
  for(const option of question.answerOptions)lines.push(`- ${option.isCorrect?'[x]':'[ ]'} ${option.text}`);
  if(question.hint)lines.push('',`**Hint:** ${question.hint}`);
  lines.push('');
 });return lines.join('\n');
}
export function formatFlashcardsMarkdown(title:string,cards:StudyCard[]):string{
 const lines=[`# ${title}`,''];
 cards.forEach((card,index)=>lines.push(`## Card ${index+1}`,'',`**Q:** ${card.front}`,'',`**A:** ${card.back}`,'','---',''));
 return lines.join('\n');
}
export function formatStudyJson(artifact:StudyArtifact):string{
 return JSON.stringify(artifact.type==='quiz'?{title:artifact.title,questions:artifact.questions}:{title:artifact.title,cards:artifact.cards.map(card=>({front:card.front,back:card.back}))},null,2);
}
