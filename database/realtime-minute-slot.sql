-- Keep the real observation even if a slow request finishes in the next
-- minute. No retroactive slot is assigned to manual or pre-upgrade calls.
SET LOCAL lock_timeout='1500ms';
ALTER TABLE tn_realtime_private.minute_samples ADD COLUMN IF NOT EXISTS scheduled_minute timestamp;
CREATE OR REPLACE FUNCTION public.tn_commit_realtime_snapshot(p_batch_id uuid, p_token uuid, p_seen_at timestamp without time zone, p_rows jsonb, p_fresh jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE b public.meta_realtime_batch%rowtype; result jsonb; keys text[]; fresh_keys text[]; captured integer;
BEGIN
  SELECT * INTO b FROM public.meta_realtime_batch WHERE id=p_batch_id FOR UPDATE;
  IF NOT FOUND OR b.status='finalized' OR p_token IS NULL OR b.collector_lock_token IS DISTINCT FROM p_token OR b.collector_lock_until IS NULL OR b.collector_lock_until<=now() THEN RAISE EXCEPTION 'snapshot lease lost'; END IF;
  IF p_seen_at IS NULL OR (b.last_successful_snapshot_at IS NOT NULL AND p_seen_at<=b.last_successful_snapshot_at) THEN RAISE EXCEPTION 'stale snapshot'; END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR coalesce(jsonb_array_length(p_rows),0)=0 THEN RAISE EXCEPTION 'empty authoritative snapshot'; END IF;
  IF p_fresh IS NOT NULL AND jsonb_typeof(p_fresh) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid fresh snapshot'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows||coalesce(p_fresh,'[]'::jsonb)) r WHERE
    (r->>'batch_id')::uuid IS DISTINCT FROM b.id OR (r->>'schedule_date')::date IS DISTINCT FROM b.schedule_date
    OR (r->>'meta_work_date')::date IS DISTINCT FROM b.meta_work_date OR r->>'wave' IS DISTINCT FROM b.wave
    OR (r->>'last_seen_at')::timestamp IS DISTINCT FROM p_seen_at OR nullif(r->>'meta_worker_key','') IS NULL
    OR (b.camp_code<>'__ALL__' AND r->>'camp_code' IS DISTINCT FROM b.camp_code)) THEN RAISE EXCEPTION 'snapshot scope mismatch'; END IF;
  SELECT array_agg(r->>'meta_worker_key') INTO keys FROM jsonb_array_elements(p_rows) r;
  SELECT array_agg(r->>'meta_worker_key') INTO fresh_keys FROM jsonb_array_elements(coalesce(p_fresh,'[]'::jsonb)) r;
  IF cardinality(keys)<>(SELECT count(DISTINCT k) FROM unnest(keys) k) OR coalesce(cardinality(fresh_keys),0)<>(SELECT count(DISTINCT k) FROM unnest(fresh_keys) k) THEN RAISE EXCEPTION 'duplicate snapshot key'; END IF;
  PERFORM tn_realtime_private.upsert_snapshot('public.meta_realtime_current'::regclass,p_rows);
  IF p_fresh IS NOT NULL THEN PERFORM tn_realtime_private.upsert_snapshot('public.meta_realtime_fresh_current'::regclass,p_fresh); END IF;
  result:=public.tn_reconcile_realtime_snapshot(p_batch_id,p_token,p_seen_at,keys,fresh_keys);
  INSERT INTO tn_realtime_private.minute_samples
    (batch_id,meta_worker_key,sampled_at,scheduled_minute,camp_code,actual_routes,current_round,
     delivery_assigned,delivery_scanned,delivery_completed,delivery_impossible,delivery_pdd_miss,
     return_pending,return_collected,return_uncollected_raw,return_absent_raw,
     freshbag_pending,freshbag_collected,freshbag_uncollected,
     fresh_delivery_assigned,fresh_delivery_scanned,fresh_delivery_completed,fresh_delivery_impossible,fresh_delivery_pdd_miss)
  SELECT c.batch_id,c.meta_worker_key,c.last_seen_at,
     date_trunc('minute',(c.raw_payload->>'scheduled_minute')::timestamp),c.camp_code,c.actual_routes,c.current_round,
     c.delivery_assigned,c.delivery_scanned,c.delivery_completed,c.delivery_impossible,c.delivery_pdd_miss,
     c.return_pending,c.return_collected,c.return_uncollected_raw,c.return_absent_raw,
     c.freshbag_pending,c.freshbag_collected,c.freshbag_uncollected,
     c.fresh_delivery_assigned,c.fresh_delivery_scanned,c.fresh_delivery_completed,c.fresh_delivery_impossible,c.fresh_delivery_pdd_miss
  FROM public.meta_realtime_current c
  WHERE c.batch_id=p_batch_id AND c.last_seen_at=p_seen_at AND c.meta_worker_key=ANY(keys);
  GET DIAGNOSTICS captured=ROW_COUNT;
  IF captured<>cardinality(keys) THEN RAISE EXCEPTION 'minute coverage mismatch'; END IF;
  RETURN result || jsonb_build_object('minute_rows',captured);
END $function$;
REVOKE ALL ON FUNCTION public.tn_commit_realtime_snapshot(uuid,uuid,timestamp,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tn_commit_realtime_snapshot(uuid,uuid,timestamp,jsonb,jsonb) TO service_role;
