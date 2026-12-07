-- A partial result may have released the unspent hold. Recovery reserves it again.
DO $$ DECLARE definition text;BEGIN
 definition:=pg_get_functiondef('energy_reserve_v1(text,text,bigint,boolean)'::regprocedure);
 IF position('IF p_quantity<=r.authorized_quantity AND r.state<>''released'' THEN RETURN r.id;END IF;' IN definition)=0 THEN RAISE EXCEPTION 'energy_resume_boundary_not_found';END IF;
 definition:=replace(definition,'IF p_quantity<=r.authorized_quantity AND r.state<>''released'' THEN RETURN r.id;END IF;',
 'IF p_quantity<=r.authorized_quantity AND (r.state=''held'' OR r.spent>=(CASE WHEN r.unlimited THEN 0 ELSE ceil(p_quantity::numeric/(r.price->>''units'')::integer)::bigint*(r.price->>''points'')::integer END)) THEN RETURN r.id;END IF;');
 EXECUTE definition;
END $$;
