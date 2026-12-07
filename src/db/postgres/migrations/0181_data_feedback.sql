ALTER TABLE user_feedback DROP CONSTRAINT user_feedback_category_check;
ALTER TABLE user_feedback ADD CONSTRAINT user_feedback_category_check CHECK(category IN ('使用问题','功能建议','其他意见','数据问题'));
CREATE OR REPLACE FUNCTION submit_feedback_v1(p_id uuid,p_category text,p_message text,p_contact text) RETURNS uuid
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE who uuid:=app_current_learner_id(); old user_feedback%ROWTYPE;
BEGIN
 IF who IS NULL THEN RAISE EXCEPTION 'feedback_identity_required'; END IF;
 IF p_id IS NULL OR p_category IS NULL OR p_message IS NULL OR p_contact IS NULL
  OR p_category NOT IN ('使用问题','功能建议','其他意见','数据问题') OR length(btrim(p_message)) NOT BETWEEN 5 AND 3000 OR length(p_contact)>120
 THEN RAISE EXCEPTION 'feedback_invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('feedback:'||who::text,0));
 SELECT * INTO old FROM user_feedback WHERE id=p_id;
 IF FOUND THEN
  IF old.category<>p_category OR old.message<>btrim(p_message) OR old.contact<>btrim(p_contact) THEN RAISE EXCEPTION 'feedback_conflict'; END IF;
  RETURN old.id;
 END IF;
 IF (SELECT count(*) FROM user_feedback WHERE learner_id=who AND created_at>now()-interval '1 hour')>=5
 THEN RAISE EXCEPTION 'feedback_rate_limited'; END IF;
 INSERT INTO user_feedback(id,learner_id,category,message,contact) VALUES(p_id,who,p_category,btrim(p_message),btrim(p_contact));
 RETURN p_id;
END; $$;

