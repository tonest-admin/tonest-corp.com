-- Isolated test database only, with the four minute migrations applied.
-- Use real snapshot and finalization functions. No external calls or identities.
BEGIN;
DO $test$
DECLARE
 day_id uuid; night_id uuid; token uuid:=gen_random_uuid();
 base timestamp; seen timestamp; batch uuid; w text; i int; n int;
 s int[]; d int[]; snapshot jsonb; res jsonb; r public.meta_realtime_current%rowtype;
BEGIN
 IF EXISTS(SELECT 1 FROM public.meta_realtime_batch) THEN
   RAISE EXCEPTION 'Only run this regression in an empty fixture database';
 END IF;
 IF has_table_privilege('authenticated','tn_realtime_private.minute_samples','select')
    OR has_function_privilege('anon','public.tn_maintain_realtime_minutes()','execute')
    OR has_function_privilege('authenticated','public.tn_maintain_realtime_minutes()','execute')
 THEN RAISE EXCEPTION 'Unsafe minute grants'; END IF;
 FOREACH w IN ARRAY ARRAY['WAVE2','WAVE1'] LOOP
   IF w='WAVE2' THEN
     base:='2004-01-08 10:00'; s:=ARRAY[4,37,43,42]; d:=ARRAY[40,40,40,41];
   ELSE
     base:='2004-01-09 23:55'; s:=ARRAY[1,7,12,11,4,54,53]; d:=ARRAY[20,20,20,21,28,28,29];
   END IF;
   INSERT INTO public.meta_realtime_batch(schedule_date,meta_work_date,camp_code,wave,status,expected_rounds,collector_lock_token,collector_lock_until)
   VALUES(base::date,base::date+(w='WAVE1')::int,'__ALL__',w,'collecting',CASE WHEN w='WAVE1' THEN 3 ELSE 2 END,token,now()+interval '4 minutes')
   RETURNING id INTO batch;
   IF w='WAVE2' THEN day_id:=batch; ELSE night_id:=batch; END IF;
   FOR i IN 1..cardinality(s) LOOP
     seen:=base+(i-1)*interval '1 minute';
     snapshot:=jsonb_build_array(jsonb_build_object(
       'batch_id',batch,'schedule_date',base::date,'meta_work_date',base::date+(w='WAVE1')::int,
       'wave',w,'camp_code','TEST','meta_worker_key','worker-A','actual_routes',ARRAY['100A00'],
       'expected_rounds',CASE WHEN w='WAVE1' THEN 3 ELSE 2 END,'current_round',1,
       'last_seen_at',seen,'first_seen_at',base,'round1_scan_started_at',base,'scan_started_at',base,
       'round1_delivery_started_at',base,'delivery_started_at',base,
       'delivery_scanned',s[i],'delivery_completed',d[i],'delivery_total',s[i]+d[i],
       'return_pending',2,'freshbag_pending',1,
       'raw_payload',jsonb_build_object('scheduled_minute',seen-interval '1 minute')));
     res:=public.tn_commit_realtime_snapshot(batch,token,seen,snapshot,NULL);
     IF (res->>'minute_rows')::int IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Missing snapshot'; END IF;
   END LOOP;
   BEGIN
     PERFORM public.tn_commit_realtime_snapshot(batch,token,seen,snapshot,NULL);
     RAISE EXCEPTION 'Replay accepted';
   EXCEPTION WHEN OTHERS THEN IF sqlerrm<>'stale snapshot' THEN RAISE; END IF; END;
 END LOOP;
 IF (SELECT count(*) FROM tn_realtime_private.minute_samples
     WHERE scheduled_minute=sampled_at-interval '1 minute')<>11 THEN RAISE EXCEPTION 'Cron slot or duplicate error'; END IF;
 res:=public.tn_maintain_realtime_minutes();
 IF (res->>'reviewed')::int<>0 THEN RAISE EXCEPTION 'Active lease ignored'; END IF;
 PERFORM public.meta_release_realtime_batch(day_id,token);
 PERFORM public.meta_release_realtime_batch(night_id,token);
 res:=public.tn_maintain_realtime_minutes();
 IF (res->>'repaired')::int<>3 THEN RAISE EXCEPTION 'Missing repairs %',res; END IF;
 SELECT * INTO STRICT r FROM public.meta_realtime_current WHERE batch_id=day_id;
 IF r.current_round<>2 OR r.round2_scan_started_at IS DISTINCT FROM timestamp '2004-01-08 10:01'
    OR r.round2_delivery_started_at IS DISTINCT FROM timestamp '2004-01-08 10:03'
    OR r.delivery_completed<>41 OR r.work_completed_at IS NOT NULL THEN RAISE EXCEPTION 'Day replay mismatch'; END IF;
 SELECT * INTO STRICT r FROM public.meta_realtime_current WHERE batch_id=night_id;
 IF r.current_round<>3 OR r.round2_delivery_started_at IS DISTINCT FROM timestamp '2004-01-09 23:58'
    OR r.round3_scan_started_at IS DISTINCT FROM timestamp '2004-01-10 00:00'
    OR r.round3_delivery_started_at IS DISTINCT FROM timestamp '2004-01-10 00:01'
    OR r.delivery_completed<>29 OR r.work_completed_at IS NOT NULL THEN RAISE EXCEPTION 'Night replay mismatch'; END IF;
 IF (public.tn_maintain_realtime_minutes()->>'repaired')::int<>0 THEN RAISE EXCEPTION 'Non-idempotent replay'; END IF;
 -- Reject an outage, wrong camp, extra single parcel and uncertain continuity.
 UPDATE tn_realtime_private.minute_samples SET delivery_scanned=5 WHERE batch_id=day_id AND sampled_at::time IN ('10:01','10:02');
 IF EXISTS(SELECT 1 FROM tn_realtime_private.minute_loads(day_id,'worker-A','TEST','WAVE2','2004-01-08 10:00','2004-01-08 10:03')) THEN
   RAISE EXCEPTION 'One parcel created a false reload'; END IF;
 UPDATE tn_realtime_private.minute_samples SET delivery_scanned=37 WHERE batch_id=day_id AND sampled_at::time='10:01';
 UPDATE tn_realtime_private.minute_samples SET delivery_scanned=43 WHERE batch_id=day_id AND sampled_at::time='10:02';
 UPDATE tn_realtime_private.minute_samples SET sampled_at='2004-01-08 10:10' WHERE batch_id=day_id AND sampled_at::time='10:03';
 IF EXISTS(SELECT 1 FROM tn_realtime_private.minute_loads(day_id,'worker-A','TEST','WAVE2','2004-01-08 10:00','2004-01-08 10:10')) THEN
   RAISE EXCEPTION 'A gap invented a delivery time'; END IF;
 UPDATE tn_realtime_private.minute_samples SET sampled_at='2004-01-08 10:03' WHERE batch_id=day_id AND sampled_at::time='10:10';
 -- Simulate a confirmed final and a separate unconfirmed archive.
 UPDATE public.meta_realtime_current SET work_completed_at=last_seen_at,all_done=true WHERE batch_id=day_id;
 UPDATE public.meta_realtime_batch SET status='completion_candidate',stable_complete_poll_count=2,work_completed_at=last_successful_snapshot_at,worker_count=1 WHERE id=day_id;
 DELETE FROM tn_realtime_private.minute_reviews;
 PERFORM public.meta_finalize_realtime_batch(day_id);
 PERFORM public.tn_archive_expired_realtime_batches(1);
 IF (SELECT count(*) FROM tn_realtime_private.minute_reviews)<>2 THEN RAISE EXCEPTION 'Review not called on both archive paths'; END IF;
 UPDATE public.meta_realtime_batch SET finalized_at=timezone('Asia/Seoul',now())-interval '23 hours 59 minutes';
 UPDATE public.meta_realtime_final SET finalized_at=timezone('Asia/Seoul',now())-interval '23 hours 59 minutes';
 IF tn_realtime_private.prune_minutes()<>0 THEN RAISE EXCEPTION 'Early cleanup'; END IF;
 UPDATE public.meta_realtime_batch SET finalized_at=timezone('Asia/Seoul',now())-interval '24 hours 1 minute';
 UPDATE public.meta_realtime_final SET finalized_at=timezone('Asia/Seoul',now())-interval '24 hours 1 minute';
 UPDATE public.meta_realtime_final SET camp_code='OTHER' WHERE batch_id=day_id;
 IF tn_realtime_private.prune_minutes()<>0 THEN RAISE EXCEPTION 'Missing final coverage'; END IF;
 UPDATE public.meta_realtime_final SET camp_code='TEST' WHERE batch_id=day_id;
 UPDATE public.meta_realtime_batch SET last_error='synthetic' WHERE id=day_id;
 IF tn_realtime_private.prune_minutes()<>0 THEN RAISE EXCEPTION 'Errored batch pruned'; END IF;
 UPDATE public.meta_realtime_batch SET last_error=NULL WHERE id=day_id;
 IF tn_realtime_private.prune_minutes()<>4 THEN RAISE EXCEPTION 'Confirmed day not pruned'; END IF;
 IF tn_realtime_private.prune_minutes()<>0 OR (SELECT count(*) FROM tn_realtime_private.minute_samples WHERE batch_id=night_id)<>7
  OR (SELECT sum(delivery_completed) FROM public.meta_realtime_final)<>70 THEN RAISE EXCEPTION 'Missing retained history or finals'; END IF;
END
$test$;
ROLLBACK;
