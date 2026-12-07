/** User-visible identity; storage workspaces are resolved by the server. */
export type ReviewScope={courseId:string;contentId?:string;sectionId?:string};
export type LearningContent={id:string;title:string;kind:'material'|'classroom';workspaceId:string;href:string;archived:boolean;sessionId?:string;documentVersionIds:string[];sections:Array<{id:string;title:string;documentVersionId:string}>};
export type ReviewRange={workspaceId:string;documentVersionIds:string[];includeUnscoped:boolean};
export const reviewScopeKeys=['course_id','content_id','section_id'] as const;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function parseReviewScope(params:URLSearchParams):ReviewScope|undefined{
 if(!reviewScopeKeys.some(key=>params.has(key)))return;
 if(reviewScopeKeys.some(key=>params.getAll(key).length>1))throw Error('invalid_review_scope');
 const courseId=params.get('course_id'),contentId=params.get('content_id'),sectionId=params.get('section_id');
 if(!courseId||!uuid.test(courseId)||contentId!==null&&!uuid.test(contentId)||sectionId!==null&&(!contentId||!uuid.test(sectionId)))throw Error('invalid_review_scope');
 return {courseId,...(contentId?{contentId}:{}),...(sectionId?{sectionId}:{})};
}
export function reviewScopeQuery(scope:ReviewScope){return new URLSearchParams({course_id:scope.courseId,...(scope.contentId?{content_id:scope.contentId}:{}),...(scope.sectionId?{section_id:scope.sectionId}:{})});}
export function sameReviewScope(a:ReviewScope|undefined,b:ReviewScope|undefined){return a?.courseId===b?.courseId&&a?.contentId===b?.contentId&&a?.sectionId===b?.sectionId;}
export function containsReviewSources(range:ReviewRange,versions:string[]){return versions.length?versions.every(id=>range.documentVersionIds.includes(id)):range.includeUnscoped;}

export function reviewRangesForContents(contents:LearningContent[],scope:ReviewScope):ReviewRange[]{
 const selected=scope.contentId?contents.filter(item=>item.id===scope.contentId):contents.filter(item=>!item.archived);
 if(scope.contentId&&!selected.length)throw Error('review_scope_not_found');
 const section=scope.sectionId?selected.flatMap(item=>item.sections).find(item=>item.id===scope.sectionId):undefined;
 if(scope.sectionId&&!section)throw Error('review_scope_not_found');
 const ranges:ReviewRange[]=[];
 for(const item of selected){
  const versions=section?[section.documentVersionId]:item.documentVersionIds;
  let range=ranges.find(value=>value.workspaceId===item.workspaceId);
  if(!range){range={workspaceId:item.workspaceId,documentVersionIds:[],includeUnscoped:!section&&item.kind==='classroom'};ranges.push(range);}
  range.documentVersionIds=[...new Set([...range.documentVersionIds,...versions])];
 }
 if(!scope.contentId){const root=ranges.find(item=>item.workspaceId===scope.courseId);if(root)root.includeUnscoped=true;else ranges.push({workspaceId:scope.courseId,documentVersionIds:[],includeUnscoped:true});}
 return ranges;
}
