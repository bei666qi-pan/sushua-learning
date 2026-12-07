-- Keep source and provider receipts with a replayable answer; energy accounting stays separate.
ALTER TABLE energy_chat_receipts ADD COLUMN context jsonb NOT NULL DEFAULT '{}';
CREATE FUNCTION teacher_chat_context_v1(p_request uuid,p_context jsonb DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;BEGIN
 IF NOT EXISTS(SELECT 1 FROM energy_requests r JOIN energy_accounts a ON a.id=r.account_id WHERE r.id=p_request AND a.learner_id=app_current_learner_id()) THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 IF p_context IS NOT NULL THEN
  IF jsonb_typeof(p_context)<>'object' OR octet_length(p_context::text)>200000 THEN RAISE EXCEPTION 'invalid_request';END IF;
  UPDATE energy_chat_receipts SET context=p_context WHERE request_id=p_request;
 END IF;
 SELECT context INTO result FROM energy_chat_receipts WHERE request_id=p_request;RETURN coalesce(result,'{}');
END $$;
REVOKE ALL ON FUNCTION teacher_chat_context_v1(uuid,jsonb) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_chat_finish_v1(uuid,text,boolean)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION teacher_chat_context_v1(uuid,jsonb) TO %I',r.rolname);END LOOP;END $$;
ALTER FUNCTION snapshot_learning_data_v1(uuid) RENAME TO snapshot_learning_data_before_teacher_context_v1;
CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;op learning_data_operations%ROWTYPE;chats jsonb;BEGIN
 result:=snapshot_learning_data_before_teacher_context_v1(p_id);SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.request_id,'reply',c.reply,'context',c.context,'createdAt',r.created_at)),'[]') INTO chats
 FROM energy_chat_receipts c JOIN energy_requests r ON r.id=c.request_id JOIN energy_accounts a ON a.id=r.account_id
 WHERE a.learner_id=op.learner_id AND (op.scope='all' OR EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(c.context->'sources','[]')) s WHERE s->>'workspaceId'=ANY(op.course_ids::text[])) OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(coalesce(c.context->'workspaceIds','[]')) w WHERE w=ANY(op.course_ids::text[])));
 RETURN result||jsonb_build_object('assistantConversations',chats);END $$;
ALTER FUNCTION finish_learning_delete_v1(uuid) RENAME TO finish_learning_delete_before_teacher_context_v1;
CREATE FUNCTION finish_learning_delete_v1(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id AND kind='delete';
 UPDATE energy_chat_receipts c SET reply='这段对话关联的学习资料已清理。',context='{}' FROM energy_requests r,energy_accounts a
 WHERE c.request_id=r.id AND a.id=r.account_id AND a.learner_id=op.learner_id AND (op.scope='all' OR EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(c.context->'sources','[]')) s WHERE s->>'workspaceId'=ANY(op.course_ids::text[])) OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(coalesce(c.context->'workspaceIds','[]')) w WHERE w=ANY(op.course_ids::text[])));
 PERFORM finish_learning_delete_before_teacher_context_v1(p_id);END $$;
DO $$ DECLARE t text;r record;BEGIN
 FOREACH t IN ARRAY ARRAY['snapshot_learning_data_v1','finish_learning_delete_v1'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %I(uuid) FROM PUBLIC',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,replace(t,'_v1','_before_teacher_context_v1')||'(uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %I(uuid) TO %I',t,r.rolname);END LOOP;
 END LOOP;END $$;
