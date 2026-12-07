CREATE FUNCTION variant_subject_hash_v1(p_subject jsonb) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path=pg_catalog AS $$
  SELECT encode(sha256(convert_to(p_subject::text,'UTF8')),'hex');
$$;
REVOKE ALL ON FUNCTION variant_subject_hash_v1(jsonb) FROM PUBLIC;
