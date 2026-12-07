/** Invalidate reads only after a confirmed change; never replay a write. */
export function notifyReviewChanged(workspaceId:string){
 window.dispatchEvent(new window.CustomEvent('sushua:review-changed',{detail:{workspaceId}}));
}
