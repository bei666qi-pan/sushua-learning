CREATE TABLE learner_feature_consents (
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  feature text NOT NULL CHECK (feature IN ('site_ai')),
  granted_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY (learner_id, feature)
);
ALTER TABLE learner_feature_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE learner_feature_consents FORCE ROW LEVEL SECURITY;
CREATE POLICY learner_feature_consent_self ON learner_feature_consents
  USING (learner_id = app_current_learner_id())
  WITH CHECK (learner_id = app_current_learner_id());
