-- Resolve the request actor once, before comparing it with the population.
-- MATERIALIZED prevents the planner from repeating this expensive scalar per name.
-- https://www.postgresql.org/docs/16/queries-with.html#QUERIES-WITH-CTE-MATERIALIZATION
CREATE OR REPLACE FUNCTION console_request_internal_v1(p_source text,p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH actor AS MATERIALIZED(SELECT console_request_initiator_v1(p_source,p_id)->>'ref' AS ref)
 SELECT EXISTS(SELECT 1 FROM actor a
  JOIN learner_observation_names n ON 'u'||n.number=a.ref
  JOIN console_excluded_identities_v1() x ON x.id=n.learner_id)
$$;
REVOKE ALL ON FUNCTION console_request_internal_v1(text,uuid) FROM PUBLIC;
