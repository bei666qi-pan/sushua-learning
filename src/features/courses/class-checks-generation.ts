import {AUTO_QUESTION_TYPES} from '../questions/generation-question-types';
import type {TenantTransaction} from '@/db/postgres/runtime';
import type {ScopedQuestionTypes} from '@/features/questions/generation-question-types';
/** Called before freezing a fresh plan, under the preparation owner's tenant. */
export async function ownedClassCheckQuestionTypes(tx:TenantTransaction,actor:{workspaceId:string;learnerId:string},preparationId:string):Promise<ScopedQuestionTypes|undefined>{
 const available=(await tx.query<{available:string|null}>("SELECT to_regclass('public.course_learning_check_items')::text AS available")).rows[0]?.available;if(!available)return;
 const row=(await tx.query<{required:boolean;questionType?:string}>(`SELECT EXISTS(SELECT 1 FROM course_learning_check_items i WHERE i.preparation_id=$1 AND i.workspace_id=$2 AND i.learner_id=$3 AND i.owns_preparation) AS required,(SELECT question_type FROM course_learning_check_items i WHERE i.preparation_id=$1 AND i.workspace_id=$2 AND i.learner_id=$3 AND i.owns_preparation LIMIT 1) AS "questionType"`,[preparationId,actor.workspaceId,actor.learnerId])).rows[0];
 return row?.required?(row.questionType==='auto'?AUTO_QUESTION_TYPES:row.questionType==='short_answer'?['short_answer']:['single_choice']):undefined;
}
