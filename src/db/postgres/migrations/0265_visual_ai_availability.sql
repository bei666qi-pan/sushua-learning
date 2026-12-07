-- Match the shared AI admission policy: access is available by default,
-- while the existing account-access check still blocks banned learners.
DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('reserve_visual_cost_v1(uuid,uuid,text)'::regprocedure);
 previous:=definition;
 definition:=replace(definition,
  'IF NOT EXISTS(SELECT 1 FROM learner_feature_consents WHERE learner_id=j.learner_id AND feature=''site_ai'' AND revoked_at IS NULL) THEN RAISE EXCEPTION ''ai_consent_required'';END IF;',
  '');
 IF definition=previous THEN RAISE EXCEPTION 'visual_ai_availability_boundary_missing';END IF;
 EXECUTE definition;
END $$;
