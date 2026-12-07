-- A restart must reuse the quantity established by a trustworthy document probe.
-- Reapplying the initial ten-page estimate can otherwise demand confirmation
-- after a shorter document has already been funded.
DO $$ DECLARE definition text; boundary text; replacement text; BEGIN
 definition:=pg_get_functiondef('energy_work_begin_legacy_v1(text,uuid)'::regprocedure);
 boundary:='rid:=energy_reserve_v1(key,kind,coalesce(qty,1),p_source=''work'' OR kind=''questions'');';
 replacement:=$patch$IF p_source='job' AND j.type='document.parse' THEN
  qty:=coalesce((SELECT e.authorized_quantity FROM energy_requests e
   JOIN energy_work_links l ON l.request_id=e.id
   WHERE l.source=p_source AND l.resource_id=p_id AND l.learner_id=lid),qty);
 END IF;
 rid:=energy_reserve_v1(key,kind,coalesce(qty,1),p_source='work' OR kind='questions');$patch$;
 IF position(boundary IN definition)=0 THEN RAISE EXCEPTION 'parse_energy_restart_boundary_missing'; END IF;
 EXECUTE replace(definition,boundary,replacement);
END $$;
