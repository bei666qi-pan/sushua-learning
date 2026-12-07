import type {VisualTarget} from '@/features/visuals/model';
import type {AssistantContext} from './assistant-context';

/** A selection without frozen positions can inform a picture but cannot target an insertion. */
export function assistantVisualTarget(workspaceId:string,context:AssistantContext|undefined,question:string):VisualTarget{
 if(context?.kind==='selection')return {
  workspaceId,context,question:context.quote+'\n用户要求：'+question,
  ...(context.range?{noteId:context.noteId,version:context.version,range:context.range}:{}),
 };
 return {workspaceId,context,question};
}
