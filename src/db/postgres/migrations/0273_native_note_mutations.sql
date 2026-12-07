-- Attach a native save receipt to the existing immutable note version; no
-- separate copy of the note or new data-retention table is introduced.
ALTER TABLE course_artifact_versions ADD COLUMN native_mutation_id uuid;
CREATE UNIQUE INDEX course_artifact_versions_native_mutation ON course_artifact_versions(artifact_id,native_mutation_id) WHERE native_mutation_id IS NOT NULL;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_artifacts','UPDATE') LOOP
  EXECUTE format('GRANT UPDATE(native_mutation_id) ON course_artifact_versions TO %I',r.rolname);
 END LOOP;
END $$;
