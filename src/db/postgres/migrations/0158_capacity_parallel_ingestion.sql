-- Four concurrent user workflows keep local batch ingestion busy while the
-- site-wide limit and worker queue still provide backpressure.
UPDATE capacity_policy SET user_limit=4 WHERE id=true AND user_limit<4;
