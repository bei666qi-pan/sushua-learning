ALTER FUNCTION console_read_v1(text,integer,integer,text,text,uuid) RENAME TO console_read_before_energy_v1;
CREATE FUNCTION console_read_v1(p_kind text,p_days integer,p_page integer,p_state text,p_type text,p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;BEGIN
 result:=console_read_before_energy_v1(p_kind,p_days,p_page,p_state,p_type,p_id);
 IF p_kind='presence' THEN RETURN result||jsonb_build_object('items',coalesce((SELECT jsonb_agg(item||jsonb_build_object('energy',CASE WHEN a.id IS NOT NULL THEN energy_snapshot_for_v1(a.id) END,'banned',coalesce(s.banned,false)) ORDER BY ordinal) FROM jsonb_array_elements(result->'items') WITH ORDINALITY t(item,ordinal) LEFT JOIN learner_observation_names n ON 'u'||n.number=item->>'ref' LEFT JOIN learners l ON l.id=n.learner_id LEFT JOIN energy_accounts a ON a.learner_id=l.id LEFT JOIN account_access s ON s.user_id=l.user_id),'[]'::jsonb));END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION console_read_v1(text,integer,integer,text,text,uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_before_energy_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION console_read_v1(text,integer,integer,text,text,uuid) TO %I',r.rolname);END LOOP;END $$;
