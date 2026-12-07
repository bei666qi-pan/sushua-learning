-- Original occurrence inventory survives refresh, retries and answer version changes.
ALTER TABLE learning_preparations
  ADD COLUMN original_manifest jsonb NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(original_manifest) = 'array');
