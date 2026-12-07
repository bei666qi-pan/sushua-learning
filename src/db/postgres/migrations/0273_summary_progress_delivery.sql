ALTER TABLE course_jobs ADD COLUMN note_delivery jsonb;
-- A partially published summary only delivers the verified source prefix.
-- Existing artifacts without a progress cursor retain their frozen legacy rule.
DO $$ DECLARE definition text;old_boundary text;new_boundary text;BEGIN
 definition:=pg_get_functiondef('energy_work_finish_v1(text,uuid,boolean)'::regprocedure);
 old_boundary:='IF c.result IS NOT NULL THEN qty:=coalesce(r.metered_quantity,r.authorized_quantity);END IF;';
 new_boundary:=$boundary$IF c.result IS NOT NULL THEN
  qty:=CASE WHEN c.note_delivery->>'version'='1'
   THEN ceil((c.note_delivery->>'sourceChars')::numeric/1000)::bigint
   ELSE coalesce(r.metered_quantity,r.authorized_quantity) END;
 END IF;$boundary$;
 IF position(old_boundary IN definition)=0 THEN RAISE EXCEPTION 'summary_energy_boundary_not_found';END IF;
 EXECUTE replace(definition,old_boundary,new_boundary);
END $$;
