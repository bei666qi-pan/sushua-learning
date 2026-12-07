ALTER TABLE learning_preparations
 ADD COLUMN generate_questions boolean NOT NULL DEFAULT true,
 ADD COLUMN generate_notes boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT learning_outputs_required CHECK(generate_questions OR generate_notes),
 ADD CONSTRAINT original_questions_required CHECK(document_kind<>'questions' OR generate_questions);
ALTER TABLE course_jobs ADD COLUMN note_checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX course_material_summary_lookup ON course_jobs(workspace_id,learner_id,(input->>'documentVersionId'))
 WHERE kind='note' AND input->>'mode'='material-summary';
