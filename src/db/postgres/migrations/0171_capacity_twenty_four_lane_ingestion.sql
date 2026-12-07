-- Local real-E2E imports are network bound and use provider fallback. Keep the
-- site guard at 100 while allowing one authenticated import owner 24 flows.
UPDATE capacity_policy SET user_limit=24 WHERE id=true AND user_limit<24;
