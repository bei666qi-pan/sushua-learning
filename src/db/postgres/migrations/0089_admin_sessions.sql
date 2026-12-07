-- Authentication infrastructure, not Workspace content. No learner/Web role
-- receives access; only a dedicated admin-auth connection may be provisioned.
CREATE TABLE admin_sessions (
  token_hash text PRIMARY KEY CHECK(token_hash ~ '^[a-f0-9]{64}$'),
  credential_version text NOT NULL CHECK(credential_version ~ '^[a-zA-Z0-9._-]{1,128}$'),
  expires_at timestamptz NOT NULL CHECK(isfinite(expires_at)),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_sessions_expiry_idx ON admin_sessions(expires_at);
REVOKE ALL ON admin_sessions FROM PUBLIC;
