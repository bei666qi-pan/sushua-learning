-- Public-bank records are learner-scoped; question content remains in the existing bank store.
CREATE TABLE public_bank_progress (
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 bank_slug text NOT NULL CHECK(length(bank_slug) BETWEEN 1 AND 200),
 bank_id bigint NOT NULL CHECK(bank_id>0), source_revision text NOT NULL CHECK(source_revision ~ '^[0-9a-f]{64}$'),
 snapshot jsonb NOT NULL CHECK(octet_length(snapshot::text)<=1500000),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0), mutation_id uuid NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(learner_id,bank_slug)
);
CREATE TABLE public_bank_progress_history (
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 bank_slug text NOT NULL, bank_id bigint NOT NULL, source_revision text NOT NULL, round_id uuid NOT NULL, saved_revision integer NOT NULL CHECK(saved_revision>0),
 snapshot jsonb NOT NULL CHECK(octet_length(snapshot::text)<=1500000), saved_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(learner_id,bank_slug,source_revision,round_id,saved_revision)
);
CREATE TABLE public_bank_progress_receipts (
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 bank_slug text NOT NULL, mutation_id uuid NOT NULL, request_hash text NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
 saved_revision integer NOT NULL CHECK(saved_revision>0), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(learner_id,bank_slug,mutation_id)
);
CREATE INDEX public_bank_progress_history_recent ON public_bank_progress_history(learner_id,bank_slug,saved_at DESC,source_revision,round_id,saved_revision);
CREATE FUNCTION guard_public_bank_progress_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('learning-data:'||NEW.learner_id::text,0));
 IF EXISTS(SELECT 1 FROM learning_data_operations WHERE learner_id=NEW.learner_id AND kind='delete' AND scope='all' AND state IN ('queued','running','failed')) THEN RAISE EXCEPTION 'learning_data_deletion_pending'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION guard_public_bank_progress_v1() FROM PUBLIC;
DO $$ DECLARE t text;r record;BEGIN
 FOREACH t IN ARRAY ARRAY['public_bank_progress','public_bank_progress_history','public_bank_progress_receipts'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY %I ON %I USING (learner_id=app_current_learner_id()) WITH CHECK (learner_id=app_current_learner_id())',t||'_owner',t);
  EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR SELECT USING (NOT EXISTS(SELECT 1 FROM learning_data_operations o WHERE o.learner_id=app_current_learner_id() AND o.kind=''delete'' AND o.scope=''all'' AND o.state IN (''queued'',''running'',''failed'')))',t||'_read_fence',t);
  EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION guard_public_bank_progress_v1()',t||'_data_fence',t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_artifacts','INSERT') LOOP
   EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO %I',t,r.rolname);
  END LOOP;
 END LOOP;
END $$;

ALTER FUNCTION finish_learning_delete_v1(uuid) RENAME TO finish_learning_delete_before_public_bank_v1;
CREATE FUNCTION finish_learning_delete_v1(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id AND kind='delete' FOR UPDATE;
 IF op.scope='all' THEN
  DELETE FROM public_bank_progress_receipts WHERE learner_id=op.learner_id;
  DELETE FROM public_bank_progress_history WHERE learner_id=op.learner_id;
  DELETE FROM public_bank_progress WHERE learner_id=op.learner_id;
 END IF;
 PERFORM finish_learning_delete_before_public_bank_v1(p_id);
END $$;
ALTER FUNCTION snapshot_learning_data_v1(uuid) RENAME TO snapshot_learning_data_before_public_bank_v1;
CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE op learning_data_operations%ROWTYPE;result jsonb;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;
 result:=snapshot_learning_data_before_public_bank_v1(p_id);
 RETURN result||jsonb_build_object('personal',coalesce(result->'personal','{}')||jsonb_build_object(
  'public_bank_progress',(SELECT coalesce(jsonb_agg(to_jsonb(p)-'mutation_id'),'[]') FROM public_bank_progress p WHERE p.learner_id=op.learner_id AND op.scope='all'),
  'public_bank_history',(SELECT coalesce(jsonb_agg(to_jsonb(h)),'[]') FROM public_bank_progress_history h WHERE h.learner_id=op.learner_id AND op.scope='all')));
END $$;
DO $$ DECLARE f text;r record;BEGIN
 FOREACH f IN ARRAY ARRAY['finish_learning_delete','snapshot_learning_data'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %I(uuid) FROM PUBLIC',f||'_v1');
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,f||'_before_public_bank_v1(uuid)','EXECUTE') LOOP
   EXECUTE format('GRANT EXECUTE ON FUNCTION %I(uuid) TO %I',f||'_v1',r.rolname);
   EXECUTE format('REVOKE EXECUTE ON FUNCTION %I(uuid) FROM %I',f||'_before_public_bank_v1',r.rolname);
  END LOOP;
 END LOOP;
END $$;
