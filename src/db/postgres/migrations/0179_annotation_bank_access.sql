-- Preserve a verified private-bank reading capability for the signed-in learner.
-- This does not grant bank management or access to any other bank.
CREATE TABLE annotation_bank_access (
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 bank_slug text NOT NULL,
 owner_key_hash text NOT NULL,
 PRIMARY KEY(learner_id,bank_slug)
);
ALTER TABLE annotation_bank_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE annotation_bank_access FORCE ROW LEVEL SECURITY;
CREATE POLICY annotation_bank_access_self ON annotation_bank_access
 USING(learner_id=app_current_learner_id()) WITH CHECK(learner_id=app_current_learner_id());
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'confirm_question_v1(uuid,uuid,text)','EXECUTE') LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON annotation_bank_access TO %I',r.rolname);
 END LOOP;
END $$;
