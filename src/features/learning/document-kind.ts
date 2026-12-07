export type DocumentKind='auto'|'questions'|'material';
export type ResolvedDocumentKind='questions'|'material'|'hybrid'|'uncertain'|'empty';
/** Rules inspect the frozen IR locally. Absence of extracted questions alone is not evidence of material. */
export function classifyParsedContent(texts:readonly string[],originalCount:number,choice:DocumentKind='auto',materialTexts:readonly string[]=[],hasImageEvidence=false):ResolvedDocumentKind{
 if(choice!=='auto')return choice;
 if(hasImageEvidence&&!originalCount)return 'material';
 const text=texts.join('\n').trim();if(!text)return 'empty';
 const prose=text.replace(/!\[[^\]]*\]\([^)]*\)/g,'').replace(/\s/g,'');
 if(originalCount>0){
  const explicitBankCues=(text.match(/(?:选择题|判断题|填空题|简答题|参考答案|答案[:：]|解析[:：])/g)??[]).length;
  // A long lecture can contain a few numbered questions or OCR false positives.
  // Sparse candidates without repeated bank structure should stay on the
  // material path instead of turning the whole deck into a tiny question bank.
  const sparseAcrossDocument=prose.length>=12_000&&prose.length/originalCount>5_000||
   texts.length>=48&&(texts.length/originalCount>5||prose.length/originalCount>1_200);
  if(sparseAcrossDocument&&explicitBankCues<2)return 'material';
  // Classification is section based. Once structurally valid originals have
  // been removed, grounded explanatory content remains useful generation
  // material instead of being discarded by a whole-document binary verdict.
  if(materialTexts.some(value=>value.trim())){
   const residual=classifyParsedContent(materialTexts,0,'auto');
   if(residual==='material')return 'hybrid';
   if(residual==='uncertain')return 'uncertain';
  }
  return 'questions';
 }
 const exerciseCue=/选择题|简答题|思考题|习题|参考答案|请(?:分析|说明|计算|回答)/;
 if(exerciseCue.test(text))return 'uncertain';
 const explanatory=/定义|是指|指的是|公式|分类|概念|条件|步骤|原理|包括|是.{4,}[。；]/.test(prose);
 // Large manuals often contain URL query separators and a few OCR fragments
 // ending in a question mark. A tiny punctuation ratio is not evidence that
 // the whole document is an exercise sheet when no original question parsed.
 const withoutUrls=text.replace(/(?:https?:\/\/|\/)[^\s，。；]+\?[^\s，。；]*/g,'');
 const questionMarks=(withoutUrls.match(/[？?]/g)??[]).length;
 const longExplanatoryManual=prose.length>=1200&&explanatory&&questionMarks/Math.max(1,prose.length)<0.001;
 if(longExplanatoryManual)return 'material';
 if(questionMarks>0)return 'uncertain';
 if(explanatory||prose.length>=12&&/[。；.!]|\|/.test(prose))return 'material';
 return 'uncertain';
}
