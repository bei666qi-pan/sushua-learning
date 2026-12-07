import type {AssistantContext} from './assistant-context';
import type {NoteOptimizationTarget} from './note-optimization-contract';
export type AssistantStartRequest={id:string;question:string;learnerId:string};
export type LearningAssistantScope={workspaceId:string;context:AssistantContext;label:string};
export type AssistantOpenDetail={scope:LearningAssistantScope;question?:string;optimization?:NoteOptimizationTarget;startRequest?:AssistantStartRequest;returnFocus?:HTMLElement};

/** Opening preserves its origin; only an explicit startRequest can submit a question. */
export function openLearningAssistant(detail:AssistantOpenDetail){
 window.dispatchEvent(new CustomEvent('sushua:learning-assistant',{detail:{...detail,returnFocus:detail.returnFocus??(document.activeElement instanceof HTMLElement?document.activeElement:undefined)}}));
}

const startedRequests=new Set<string>();
/** One explicit gesture survives responsive remounts; it never becomes a replay queue. */
export function consumeAssistantStart(learnerId:string,workspaceId:string,requestId:string){
 const key=`${learnerId}:${workspaceId}:${requestId}`;
 if(startedRequests.has(key))return false;
 startedRequests.add(key);return true;
}
