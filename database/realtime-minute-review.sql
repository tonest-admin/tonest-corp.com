-- Replay is local to a batch, camp and exact worker key. The ledger survives
-- pruning so that a closed batch can be audited without a second raw copy.
CREATE TABLE IF NOT EXISTS tn_realtime_private.minute_reviews (
  batch_id uuid PRIMARY KEY REFERENCES public.meta_realtime_batch(id),
  snapshot_at timestamp NOT NULL, reviewed_at timestamp NOT NULL,
  sample_count integer NOT NULL, worker_count integer NOT NULL,
  found_loads integer NOT NULL DEFAULT 0, repaired integer NOT NULL DEFAULT 0,
  pending integer NOT NULL DEFAULT 0, ambiguous integer NOT NULL DEFAULT 0,
  removed integer NOT NULL DEFAULT 0, removed_at timestamp
);
ALTER TABLE tn_realtime_private.minute_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tn_realtime_private.minute_reviews FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON tn_realtime_private.minute_reviews TO service_role;

-- Conservative full-trace pass. Return only boundaries with an observed
-- preceding delivery, a stable reload, then a distinct delivery increase.
-- Never infer a start from the first non-zero observation, a long gap,
-- a plan-only change, a counter reset, or an unexplained route replacement.
CREATE OR REPLACE FUNCTION tn_realtime_private.minute_loads(
 p_batch uuid,p_worker text,p_camp text,p_wave text,p_anchor timestamp,p_until timestamp)
RETURNS TABLE(scan_at timestamp,delivery_at timestamp,previous_at timestamp,qty integer,samples integer)
LANGUAGE plpgsql STABLE SET search_path='' AS $fn$
DECLARE
 r tn_realtime_private.minute_samples%rowtype;
 prev tn_realtime_private.minute_samples%rowtype;
 gain int; net int:=0; rises int:=0; zeros int:=0;
 boundary timestamp; last_rise timestamp; last_drop timestamp;
 ready boolean:=false; stopped boolean:=false;
BEGIN
 IF p_anchor IS NULL OR p_until<=p_anchor THEN RETURN; END IF;
 FOR r IN SELECT s.* FROM tn_realtime_private.minute_samples s
   WHERE s.batch_id=p_batch AND s.meta_worker_key=p_worker AND s.sampled_at BETWEEN p_anchor AND p_until
   ORDER BY s.sampled_at
 LOOP
   IF r.camp_code IS DISTINCT FROM p_camp THEN RETURN; END IF;
   IF prev.sampled_at IS NULL THEN
     -- If capture started mid-shift, use the first observation only as
     -- a baseline. Require a real increase before tracking later reloads.
     IF r.sampled_at=p_anchor AND r.delivery_completed>0 THEN last_drop:=p_anchor; END IF;
   ELSE
     IF r.sampled_at-prev.sampled_at>interval '150 seconds'
       OR r.delivery_completed<prev.delivery_completed
       OR (cardinality(r.actual_routes)>0 AND cardinality(prev.actual_routes)>0
           AND NOT (r.actual_routes && prev.actual_routes)) THEN RETURN; END IF;
     gain:=r.delivery_scanned-prev.delivery_scanned
         -greatest(0,prev.delivery_impossible-r.delivery_impossible)
         -greatest(0,prev.delivery_pdd_miss-r.delivery_pdd_miss);
     IF r.delivery_completed>prev.delivery_completed THEN
       IF ready AND boundary IS NOT NULL
          AND gain+r.delivery_completed-prev.delivery_completed>=0 THEN
         scan_at:=boundary; delivery_at:=r.sampled_at; previous_at:=last_drop;
         qty:=net; samples:=rises; RETURN NEXT;
       END IF;
       boundary:=NULL; net:=0; rises:=0; ready:=false; stopped:=false;
       last_drop:=r.sampled_at; zeros:=0;
     ELSIF last_drop IS NOT NULL THEN
       IF gain<0 OR (gain>0 AND net<3 AND r.sampled_at-last_rise>interval '5 minutes') THEN
         net:=0; rises:=0; boundary:=NULL; ready:=false;
       END IF;
       IF gain>0 THEN
         boundary:=coalesce(boundary,r.sampled_at);
         last_rise:=r.sampled_at; net:=net+gain; rises:=rises+1;
       END IF;
       stopped:=stopped OR r.sampled_at-last_drop>=interval '30 minutes';
       ready:=net>=30 OR (net>=10 AND rises>=2) OR (net>=3 AND stopped);
     END IF;
   END IF;
   IF r.delivery_scanned=0 AND r.freshbag_pending=0 AND
      (p_wave='WAVE1' OR r.return_pending=0) THEN
     zeros:=zeros+1;
   ELSE zeros:=0; END IF;
   stopped:=stopped OR zeros>=2;
   prev:=r;
 END LOOP;
END
$fn$;
REVOKE ALL ON FUNCTION tn_realtime_private.minute_loads(uuid,text,text,text,timestamp,timestamp) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION tn_realtime_private.minute_loads(uuid,text,text,text,timestamp,timestamp) TO service_role;

-- Called with the batch row locked, before moving its workers to final.
-- Only fill missing milestones. Completion and the two stable polls stay
-- with the normal collector; replay does not close work by itself.
CREATE OR REPLACE FUNCTION tn_realtime_private.review_minutes(p_batch uuid)
RETURNS integer LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE
 b public.meta_realtime_batch%rowtype;
 c public.meta_realtime_current%rowtype;
 j jsonb; hits jsonb; trace jsonb;
 anchor timestamp; s timestamp; d timestamp; prior timestamp;
 base integer; dest integer; wanted integer; sample_rows integer; people integer;
 found_loads_n integer:=0; repairs integer:=0; conflicts integer:=0; open_count integer:=0;
 kst timestamp:=timezone('Asia/Seoul',now());
BEGIN
 SELECT * INTO b FROM public.meta_realtime_batch WHERE id=p_batch FOR UPDATE;
 IF NOT FOUND OR b.status='finalized' OR b.last_successful_snapshot_at IS NULL THEN RETURN 0; END IF;
 IF EXISTS(SELECT 1 FROM tn_realtime_private.minute_reviews a WHERE a.batch_id=p_batch
     AND a.snapshot_at=b.last_successful_snapshot_at) THEN RETURN 0; END IF;
 SELECT count(*),count(DISTINCT m.meta_worker_key) INTO sample_rows,people
 FROM tn_realtime_private.minute_samples m WHERE m.batch_id=p_batch;
 IF sample_rows=0 THEN RETURN 0; END IF;
 wanted:=CASE WHEN b.wave='WAVE1' THEN 3 ELSE 2 END;
 FOR c IN SELECT * FROM public.meta_realtime_current
   WHERE batch_id=p_batch AND schedule_date=b.schedule_date AND wave=b.wave
 LOOP
   -- Always inspect the recorded day. Only use new evidence after
   -- already-confirmed deliveries. Known timestamps are never guessed.
   base:=1; anchor:=c.round1_delivery_started_at;
   IF anchor IS NULL THEN CONTINUE; END IF;
   SELECT coalesce(jsonb_agg(to_jsonb(h) ORDER BY h.scan_at),'[]'::jsonb) INTO hits
     FROM tn_realtime_private.minute_loads(p_batch,c.meta_worker_key,c.camp_code,b.wave,anchor,c.last_seen_at) h;
   found_loads_n:=found_loads_n+jsonb_array_length(hits);
   IF c.work_completed_at IS NOT NULL
     OR c.last_seen_at<>b.last_successful_snapshot_at OR c.expected_rounds<>wanted
     OR b.status='error' OR b.last_error IS NOT NULL THEN CONTINUE; END IF;
   -- An ambiguous track blocks that camp, not other camps in __ALL__.
   -- The batch as a whole still cannot finalize or be pruned.
   IF b.unresolved_identity_count>0 AND EXISTS(
      SELECT 1 FROM tn_realtime_private.identity_evidence e WHERE e.batch_id=p_batch
      AND e.source='current' AND e.reason IN ('unresolved_missing_track','legacy_unresolved_snapshot')
      AND coalesce(e.payload->>'camp_code',c.camp_code)=c.camp_code
   ) THEN CONTINUE; END IF;
   IF c.round2_delivery_started_at IS NOT NULL THEN
     IF wanted=2 OR c.round3_delivery_started_at IS NOT NULL THEN CONTINUE; END IF;
     base:=2; anchor:=c.round2_delivery_started_at;
     SELECT coalesce(jsonb_agg(to_jsonb(h) ORDER BY h.scan_at),'[]'::jsonb) INTO hits
       FROM tn_realtime_private.minute_loads(p_batch,c.meta_worker_key,c.camp_code,b.wave,anchor,c.last_seen_at) h;
   END IF;
   IF jsonb_array_length(hits)>wanted-base THEN conflicts:=conflicts+1; CONTINUE; END IF;
   dest:=base;
   FOR j IN SELECT value FROM jsonb_array_elements(hits)
   LOOP
     dest:=dest+1;
     s:=(j->>'scan_at')::timestamp; d:=(j->>'delivery_at')::timestamp;
     prior:=(j->>'previous_at')::timestamp;
     IF c.current_round NOT IN (dest-1,dest) OR NOT(anchor<=prior AND prior<s AND s<d AND d<=c.last_seen_at)
        OR (dest=2 AND (c.round2_delivery_started_at IS NOT NULL OR
             (c.round2_scan_started_at IS NOT NULL AND c.round2_scan_started_at<>s)))
        OR (dest=3 AND (c.round3_delivery_started_at IS NOT NULL OR
             (c.round3_scan_started_at IS NOT NULL AND c.round3_scan_started_at<>s))) THEN
       conflicts:=conflicts+1; EXIT;
     END IF;
     trace:=coalesce(c.raw_payload->'round_tracking','{}'::jsonb);
     trace:=trace || jsonb_build_object('round',dest,'version',2,'pending',null,'rescan_at',null,
       'last_delivery_at',greatest(d,(trace->>'last_delivery_at')::timestamp),
       'transitions',coalesce((SELECT jsonb_agg(z.value) FROM jsonb_array_elements(trace->'transitions') z
         WHERE (z.value->>'round')::int<dest),'[]'::jsonb)||
         jsonb_build_array(j||jsonb_build_object('round',dest,'reason','minute_replay','at',kst)));
     UPDATE public.meta_realtime_current x SET
       current_round=dest,
       round1_completed_at=CASE WHEN dest=2 AND (x.round1_completed_at IS NULL OR x.round1_completed_at>s) THEN prior ELSE x.round1_completed_at END,
       round1_completion_detected_at=CASE WHEN dest=2 AND (x.round1_completed_at IS NULL OR x.round1_completed_at>s) THEN kst ELSE x.round1_completion_detected_at END,
       round1_completion_method=CASE WHEN dest=2 AND (x.round1_completed_at IS NULL OR x.round1_completed_at>s) THEN 'minute_replay' ELSE x.round1_completion_method END,
       round2_scan_started_at=CASE WHEN dest=2 THEN s ELSE x.round2_scan_started_at END,
       round2_delivery_started_at=CASE WHEN dest=2 THEN d ELSE x.round2_delivery_started_at END,
       round2_completed_at=CASE WHEN dest=3 AND (x.round2_completed_at IS NULL OR x.round2_completed_at>s) THEN prior ELSE x.round2_completed_at END,
       round2_completion_detected_at=CASE WHEN dest=3 AND (x.round2_completed_at IS NULL OR x.round2_completed_at>s) THEN kst ELSE x.round2_completion_detected_at END,
       round2_completion_method=CASE WHEN dest=3 AND (x.round2_completed_at IS NULL OR x.round2_completed_at>s) THEN 'minute_replay' ELSE x.round2_completion_method END,
       round3_scan_started_at=CASE WHEN dest=3 THEN s ELSE x.round3_scan_started_at END,
       round3_delivery_started_at=CASE WHEN dest=3 THEN d ELSE x.round3_delivery_started_at END,
       exact_complete_candidate_at=NULL,raw_payload=jsonb_set(x.raw_payload,'{round_tracking}',trace),updated_at=kst
     WHERE x.id=c.id AND x.batch_id=b.id AND x.last_seen_at=c.last_seen_at AND x.work_completed_at IS NULL
     RETURNING x.* INTO STRICT c;
     repairs:=repairs+1; anchor:=d;
   END LOOP;
 END LOOP;
 SELECT count(*) INTO open_count FROM public.meta_realtime_current x WHERE x.batch_id=p_batch
   AND (x.scan_started_at IS NOT NULL OR x.delivery_total>0 OR x.return_pending>0 OR x.freshbag_pending>0)
   AND (x.current_round<wanted OR (CASE WHEN wanted=3 THEN x.round3_delivery_started_at ELSE x.round2_delivery_started_at END) IS NULL);
 INSERT INTO tn_realtime_private.minute_reviews AS old
   (batch_id,snapshot_at,reviewed_at,sample_count,worker_count,found_loads,repaired,pending,ambiguous)
 VALUES (p_batch,b.last_successful_snapshot_at,kst,sample_rows,people,found_loads_n,repairs,open_count,conflicts)
 ON CONFLICT(batch_id) DO UPDATE SET snapshot_at=excluded.snapshot_at,reviewed_at=kst,
   sample_count=excluded.sample_count,worker_count=excluded.worker_count,found_loads=excluded.found_loads,
   repaired=old.repaired+excluded.repaired,pending=excluded.pending,ambiguous=excluded.ambiguous;
 RETURN repairs;
END
$fn$;
REVOKE ALL ON FUNCTION tn_realtime_private.review_minutes(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION tn_realtime_private.review_minutes(uuid) TO service_role;

-- Recheck physical final coverage before every page. Orphaned identities,
-- unconfirmed archival, recent closure and mismatched keys all retain data.
-- This function never deletes from current, final or the evidence stores.
CREATE OR REPLACE FUNCTION tn_realtime_private.prune_minutes()
RETURNS integer LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE
 cutoff timestamp:=timezone('Asia/Seoul',now())-interval '24 hours';
 job record; affected integer;
BEGIN
 FOR job IN SELECT b.id,b.wave,b.schedule_date,b.meta_work_date,a.sample_count,a.removed
   FROM public.meta_realtime_batch b JOIN tn_realtime_private.minute_reviews a ON a.batch_id=b.id
   WHERE b.status='finalized' AND b.archive_reason='completion_confirmed'
     AND b.finalized_at<=cutoff AND b.work_completed_at IS NOT NULL AND b.last_error IS NULL
     AND b.unresolved_identity_count=0 AND b.stable_complete_poll_count>=2
     AND a.snapshot_at=b.last_successful_snapshot_at AND a.pending=0 AND a.ambiguous=0
     AND a.removed_at IS NULL AND a.sample_count>a.removed
     AND NOT EXISTS(SELECT 1 FROM public.meta_realtime_current c WHERE c.batch_id=b.id)
     AND NOT EXISTS(SELECT 1 FROM tn_realtime_private.identity_evidence e
       WHERE e.batch_id=b.id AND e.source='current' AND e.reason IN ('unresolved_missing_track','legacy_unresolved_snapshot'))
   ORDER BY b.finalized_at,b.id FOR UPDATE OF b,a SKIP LOCKED
 LOOP
   IF (SELECT count(*) FROM tn_realtime_private.minute_samples WHERE batch_id=job.id)
       <>job.sample_count-job.removed THEN CONTINUE; END IF;
   IF EXISTS (
     SELECT 1 FROM (
       SELECT h.meta_worker_key,h.camp_code,max(h.sampled_at) AS last_at,max(h.current_round) AS top_round
       FROM tn_realtime_private.minute_samples h WHERE h.batch_id=job.id GROUP BY 1,2
     ) s WHERE NOT EXISTS (
       SELECT 1 FROM public.meta_realtime_final f
       WHERE f.batch_id=job.id AND f.meta_worker_key=s.meta_worker_key AND f.camp_code=s.camp_code
         AND f.schedule_date=job.schedule_date AND f.meta_work_date=job.meta_work_date AND f.wave=job.wave
         AND f.finalized_at<=cutoff AND f.archive_reason='completion_confirmed' AND f.last_seen_at>=s.last_at
         AND f.actual_rounds>=s.top_round AND f.actual_rounds=CASE WHEN job.wave='WAVE1' THEN 3 ELSE 2 END
         AND f.work_completed_at IS NOT NULL
         AND (CASE WHEN job.wave='WAVE1' THEN f.round3_delivery_started_at ELSE f.round2_delivery_started_at END) IS NOT NULL
     )
   ) THEN CONTINUE; END IF;
   WITH picked AS MATERIALIZED (
     SELECT h.batch_id,h.meta_worker_key,h.sampled_at
     FROM tn_realtime_private.minute_samples h WHERE h.batch_id=job.id
     ORDER BY h.meta_worker_key,h.sampled_at LIMIT 5000
   )
   DELETE FROM tn_realtime_private.minute_samples h USING picked p
   WHERE h.batch_id=job.id AND (h.batch_id,h.meta_worker_key,h.sampled_at)=(p.batch_id,p.meta_worker_key,p.sampled_at);
   GET DIAGNOSTICS affected=ROW_COUNT;
   UPDATE tn_realtime_private.minute_reviews SET removed=removed+affected,
     removed_at=CASE WHEN removed+affected=sample_count THEN timezone('Asia/Seoul',now()) END
   WHERE batch_id=job.id;
   RETURN affected;
 END LOOP;
 RETURN 0;
END
$fn$;
REVOKE ALL ON FUNCTION tn_realtime_private.prune_minutes() FROM PUBLIC,anon,authenticated;
GRANT DELETE ON tn_realtime_private.minute_samples TO service_role;
GRANT EXECUTE ON FUNCTION tn_realtime_private.prune_minutes() TO service_role;

-- Review at most two shifts per maintenance run. Never race a collector
-- with a valid lease or repeatedly reprocess an unchanged snapshot.
CREATE OR REPLACE FUNCTION public.tn_maintain_realtime_minutes()
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE b_id uuid; checked integer:=0; repaired integer:=0; pruned integer;
BEGIN
 FOR b_id IN SELECT b.id FROM public.meta_realtime_batch b
   LEFT JOIN tn_realtime_private.minute_reviews a ON a.batch_id=b.id
   WHERE b.camp_code='__ALL__' AND b.status IN ('collecting','overdue','completion_candidate')
     AND b.last_error IS NULL AND (b.collector_lock_until IS NULL OR b.collector_lock_until<now())
     AND b.last_successful_snapshot_at IS NOT NULL AND a.snapshot_at IS DISTINCT FROM b.last_successful_snapshot_at
     AND EXISTS (SELECT 1 FROM tn_realtime_private.minute_samples m WHERE m.batch_id=b.id)
   ORDER BY a.reviewed_at NULLS FIRST,b.id LIMIT 2 FOR UPDATE OF b SKIP LOCKED
 LOOP
   repaired:=repaired+tn_realtime_private.review_minutes(b_id);
   checked:=checked+1;
 END LOOP;
 pruned:=tn_realtime_private.prune_minutes();
 RETURN jsonb_build_object('reviewed',checked,'repaired',repaired,'pruned',pruned);
END
$fn$;
REVOKE ALL ON FUNCTION public.tn_maintain_realtime_minutes() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tn_maintain_realtime_minutes() TO service_role;

