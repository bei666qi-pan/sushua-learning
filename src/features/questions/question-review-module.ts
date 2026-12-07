import type {PostgresRuntime} from '@/db/postgres/runtime';

type ReviewQuestion={reviewed?:boolean;id:string;workspaceId:string;versionId:string;version:number;origin:string;parentQuestionId:string|null;status:string;type:string;stem:string;chapter:string|null;options:unknown;answer:unknown;rubric?:unknown;explanation:string|null;answerValidation:string|null};
/** Review answers are only returned to active owners/editors, not content viewers. */
export function createQuestionReviewModule(runtime:PostgresRuntime) {
  return {async read(actor:{learnerId:string},versionId:string):Promise<ReviewQuestion> {
    return runtime.withTenant(actor,async({query})=>{
      const result=await query<ReviewQuestion>(`SELECT q.id,q.workspace_id AS "workspaceId",v.id AS "versionId",v.version,
        EXISTS(SELECT 1 FROM question_confirmations c WHERE c.question_version_id=v.id AND c.workspace_id=v.workspace_id) AS reviewed,q.origin,q.parent_question_id AS "parentQuestionId",q.status,q.type,v.stem,v.chapter,v.options,v.answer,v.rubric,v.explanation,v.rubric->>'answerValidation' AS "answerValidation"
        FROM question_versions v JOIN questions q ON q.id=v.question_id AND q.workspace_id=v.workspace_id
        JOIN workspaces w ON w.id=q.workspace_id AND w.deleted_at IS NULL
        JOIN workspace_members m ON m.workspace_id=w.id AND m.learner_id=$2 AND m.role IN ('owner','editor')
        WHERE v.id=$1 AND q.status<>'archived'`,[versionId,actor.learnerId]);
      if(!result.rows[0]) throw new Error('question_review_not_found');
      return result.rows[0];
    });
  }};
}
