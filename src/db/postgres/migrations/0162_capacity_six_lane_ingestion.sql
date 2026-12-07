-- Keep one user's admission limit aligned with the six execution lanes used by
-- the worker and bulk importer. The site-wide cap remains the final backpressure.
UPDATE capacity_policy SET user_limit=6 WHERE id=true AND user_limit<6;
