-- Report the user-facing goal, not the smaller set of schedulable candidates.
DO $$ DECLARE definition text; previous text; BEGIN
 definition:=pg_get_functiondef('console_business_outcome_before_progressive_v2(text,uuid)'::regprocedure);
 previous:=definition;
 definition:=replace(definition,'THEN p.target_count END','THEN coalesce(p.target_questions,p.target_count) END');
 IF definition=previous THEN RAISE EXCEPTION 'console_delivery_target_not_updated'; END IF;
 EXECUTE definition;

 definition:=pg_get_functiondef('console_business_v2(integer,integer,text,text,uuid)'::regprocedure);
 previous:=definition;
 definition:=replace(definition,$old$p_type NOT IN('','material','questions','courses'$old$,$new$p_type NOT IN('','materials','material','questions','courses'$new$);
 definition:=replace(definition,$old$p_type='' OR r.module=p_type OR$old$,$new$p_type='' OR r.module=p_type OR (p_type='materials' AND r.module IN('material','questions','flashcards')) OR$new$);
 definition:=replace(definition,'CASE WHEN p_id IS NOT NULL THEN console_business_outcome_v2(f.source,f.id) ELSE NULL END','console_business_outcome_v2(f.source,f.id)');
 IF definition=previous OR position('CASE WHEN p_id IS NOT NULL THEN console_business_outcome_v2' in definition)>0
  OR position('p_type=''materials''' in definition)=0 THEN RAISE EXCEPTION 'console_delivery_list_not_updated'; END IF;
 EXECUTE definition;
END $$;
