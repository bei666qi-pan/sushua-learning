-- Better Auth 1.7.3+ identifies accounts by provider and no longer writes issuer.
-- The unique constraint fails safely if existing provider/account pairs conflict.
ALTER TABLE auth_accounts ALTER COLUMN issuer DROP NOT NULL;
ALTER TABLE auth_accounts DROP CONSTRAINT auth_accounts_issuer_unique;
ALTER TABLE auth_accounts ADD CONSTRAINT auth_accounts_provider_unique UNIQUE (provider_id, account_id);
