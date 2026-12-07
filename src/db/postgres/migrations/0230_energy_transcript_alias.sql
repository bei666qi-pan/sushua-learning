-- The local `kind` variable must not shadow the course_jobs column during transcript admission.
DO $$ DECLARE definition text;BEGIN
 definition:=pg_get_functiondef('energy_work_begin_v1(text,uuid)'::regprocedure);
 IF position('FROM course_jobs WHERE id::text=j.idempotency_key AND kind=''link''' IN definition)=0 THEN
  RAISE EXCEPTION 'energy_transcript_admission_boundary_not_found';
 END IF;
 definition:=replace(definition,'FROM course_jobs WHERE id::text=j.idempotency_key AND kind=''link''',
  'FROM course_jobs transcript_job WHERE transcript_job.id::text=j.idempotency_key AND transcript_job.kind=''link''');
 EXECUTE definition;
END $$;
