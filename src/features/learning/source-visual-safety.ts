/** Pages whose OCR text cannot preserve a visual relationship remain readable,
 * but must not be treated as reliable evidence for generated questions. */
export function visualReviewPageNumbers(coverage:unknown):Set<number>{
 if(!coverage||typeof coverage!=='object'||!('pages' in coverage)||!Array.isArray(coverage.pages))return new Set();
 return new Set(coverage.pages.flatMap((page:unknown)=>{
  if(!page||typeof page!=='object')return [];
  const p=page as {pageNumber?:unknown;status?:unknown;reason?:unknown};
  return p.status==='ocr'&&p.reason==='visual_context_unverified'&&typeof p.pageNumber==='number'&&Number.isInteger(p.pageNumber)&&p.pageNumber>0?[p.pageNumber]:[];
 }));
}
export function safeQuestionSources<T extends {pageNumber:number}>(sources:readonly T[],unsafePages:Set<number>):T[]{
 return sources.filter(source=>!unsafePages.has(source.pageNumber));
}
export function protectOriginalVisuals<T extends {sources:Array<{page_id:string}>;eligible:boolean;rubric:{originalValidationIssue:string|null;originalWarnings:string[]}}>(originals:readonly T[],sources:readonly {pageId:string;pageNumber:number}[],unsafePages:Set<number>):T[]{
 const unsafeIds=new Set(sources.filter(source=>unsafePages.has(source.pageNumber)).map(source=>source.pageId));
 return originals.map(original=>original.sources.some(source=>unsafeIds.has(source.page_id))?{
  ...original,eligible:false,rubric:{...original.rubric,originalValidationIssue:'visual_context_required',originalWarnings:[...new Set([...original.rubric.originalWarnings,'visual_context_required'])]},
 }:original);
}
