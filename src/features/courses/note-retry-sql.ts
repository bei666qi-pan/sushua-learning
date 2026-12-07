// `j` is the authorized course_jobs row in both material projections.
export const noteOutcomeUnconfirmedSql=`(j.note_checkpoint ? 'pending' OR EXISTS(SELECT 1 FROM course_note_drafts d WHERE d.job_id=j.id AND d.state='sent'))`;
export const noteCanRetrySql=`(j.state='failed' AND NOT ${noteOutcomeUnconfirmedSql} AND j.attempt<3 AND j.created_at>now()-interval '1 day')`;
