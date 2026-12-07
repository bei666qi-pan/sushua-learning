-- Keep financial evidence, erase newly persisted response bodies with learning data.
ALTER FUNCTION finish_learning_delete_v1(uuid) RENAME TO finish_learning_delete_before_model_output_v2;
CREATE FUNCTION finish_learning_delete_v1(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;
 PERFORM finish_learning_delete_before_model_output_v2(p_id);
 UPDATE ai_budget_reservations SET output=NULL WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
END $$;
REVOKE ALL ON FUNCTION finish_learning_delete_v1(uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'finish_learning_delete_before_model_output_v2(uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION finish_learning_delete_v1(uuid) TO %I',r.rolname);END LOOP;END $$;
