BEGIN;
CREATE OR REPLACE FUNCTION public.tn_prune_finalized_realtime_history(p_batch_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 5000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE v_batch uuid; v_deleted bigint:=0;
BEGIN
  SELECT b.id INTO v_batch FROM public.meta_realtime_batch b
  WHERE b.status='finalized' AND b.finalized_at IS NOT NULL
    AND (p_batch_id IS NULL OR b.id=p_batch_id)
    AND (b.archive_reason='completion_confirmed' OR
      (b.archive_reason='window_closed_unconfirmed' AND b.schedule_date<timezone('Asia/Seoul',now())::date-1))
    AND NOT EXISTS(SELECT 1 FROM public.meta_realtime_current c WHERE c.batch_id=b.id)
    AND EXISTS(SELECT 1 FROM public.meta_realtime_history h
      JOIN public.meta_realtime_final f ON f.batch_id=h.batch_id AND f.meta_worker_key=h.meta_worker_key
      WHERE h.batch_id=b.id AND f.finalized_at IS NOT NULL AND f.last_seen_at>=h.sampled_at
      AND f.schedule_date=h.schedule_date AND f.wave=h.wave
      AND f.camp_code IS NOT DISTINCT FROM h.camp_code
      AND (h.current_round IS NULL OR f.actual_rounds>=h.current_round))
  ORDER BY b.schedule_date,b.wave,b.id LIMIT 1 FOR UPDATE OF b SKIP LOCKED;
  IF v_batch IS NULL THEN RETURN jsonb_build_object('ok',true,'deleted_history_rows',0); END IF;
  WITH picked AS MATERIALIZED (
    SELECT h.id,f.id AS final_id,h.freshbag_total,h.actual_routes
    FROM public.meta_realtime_history h
    JOIN public.meta_realtime_final f ON f.batch_id=h.batch_id AND f.meta_worker_key=h.meta_worker_key
    WHERE h.batch_id=v_batch AND f.finalized_at IS NOT NULL AND f.last_seen_at>=h.sampled_at
      AND f.schedule_date=h.schedule_date AND f.wave=h.wave
      AND f.camp_code IS NOT DISTINCT FROM h.camp_code
      AND (h.current_round IS NULL OR f.actual_rounds>=h.current_round)
    ORDER BY h.sampled_at,h.id LIMIT greatest(1,least(coalesce(p_limit,5000),5000))
  ), peaks AS (
    SELECT final_id,max(coalesce(freshbag_total,0)) AS peak FROM picked GROUP BY final_id
  ), routes AS (
    SELECT p.final_id,array_agg(DISTINCT x.route ORDER BY x.route) AS routes
    FROM picked p CROSS JOIN LATERAL unnest(coalesce(p.actual_routes,array[]::text[])) x(route)
    WHERE x.route IS NOT NULL AND x.route<>'' GROUP BY p.final_id
  ), merged AS (
    UPDATE public.meta_realtime_final f SET
      freshbag_peak_total=greatest(coalesce(f.freshbag_peak_total,0),coalesce(f.freshbag_total,0),p.peak),
      freshbag_peak_collection_rate=CASE WHEN greatest(coalesce(f.freshbag_peak_total,0),coalesce(f.freshbag_total,0),p.peak)>0
        THEN round(least(100::numeric,greatest(0::numeric,coalesce(f.freshbag_collected,0)::numeric/greatest(coalesce(f.freshbag_peak_total,0),coalesce(f.freshbag_total,0),p.peak)*100)),2) END,
      observed_routes=ARRAY(SELECT DISTINCT x FROM unnest(coalesce(f.observed_routes,array[]::text[])||coalesce(f.actual_routes,array[]::text[])||coalesce(r.routes,array[]::text[])) x WHERE x IS NOT NULL AND x<>'' ORDER BY x)
    FROM peaks p LEFT JOIN routes r USING(final_id) WHERE f.id=p.final_id
    RETURNING f.id
  ), deleted AS (
    DELETE FROM public.meta_realtime_history h USING picked p,merged m
    WHERE h.id=p.id AND h.batch_id=v_batch AND m.id=p.final_id RETURNING h.id
  )
  SELECT count(*) INTO v_deleted FROM deleted;
  UPDATE public.meta_realtime_batch SET history_removed_count=coalesce(history_removed_count,0)+v_deleted,
    history_compacted_at=timezone('Asia/Seoul',now()) WHERE id=v_batch;
  RETURN jsonb_build_object('ok',true,'batch_id',v_batch,'deleted_history_rows',v_deleted);
END;
$function$
;
REVOKE ALL ON FUNCTION public.tn_prune_finalized_realtime_history(uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tn_prune_finalized_realtime_history(uuid,integer) TO service_role;
CREATE OR REPLACE FUNCTION public.meta_finalize_realtime_batch(p_batch_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_batch public.meta_realtime_batch%rowtype;
  v_current_count integer;
  v_final_count integer;
  v_cleanup jsonb;
  v_close timestamp without time zone;
begin
  select * into v_batch
  from public.meta_realtime_batch
  where id=p_batch_id
  for update;

  if not found then
    raise exception 'META batch not found: %',p_batch_id;
  end if;

  if v_batch.status='finalized' then
    select count(*) into v_final_count
    from public.meta_realtime_final
    where batch_id=p_batch_id;
    return jsonb_build_object('ok',true,'already_finalized',true,'final_rows',v_final_count);
  end if;

  if v_batch.work_completed_at is null or coalesce(v_batch.stable_complete_poll_count,0)<2 then
    raise exception 'META batch completion not confirmed: %',p_batch_id;
  end if;

  -- Match MAROOWELL collector: night closes at 08:00 next day, day at 23:59.
  v_close:=case when v_batch.wave='WAVE1' then (v_batch.schedule_date+1)+time '08:00' else v_batch.schedule_date+time '23:59' end;
  if timezone('Asia/Seoul',now()) < v_close then
    raise exception 'META metrics close time has not been reached';
  end if;
  if not exists(select 1 from public.meta_realtime_current c where c.batch_id=p_batch_id and c.work_completed_at is not null) then
    raise exception 'META batch has no completed worker';
  end if;
  if exists(select 1 from public.meta_realtime_current c where c.batch_id=p_batch_id
    and (c.scan_started_at is not null or c.delivery_assigned>0 or c.delivery_scanned>0 or c.delivery_completed>0 or c.delivery_impossible>0 or c.delivery_pdd_miss>0 or c.return_pending>0 or c.freshbag_pending>0)
    and (c.work_completed_at is null or c.current_round < case when c.wave='WAVE1' then 3 else 2 end
      or (case when c.wave='WAVE1' then c.round3_delivery_started_at else c.round2_delivery_started_at end) is null)) then
    raise exception 'META final round is not complete';
  end if;
  -- Bring the latest fresh snapshot into the same transaction as finalization.
  update public.meta_realtime_current c set
    fresh_delivery_assigned=f.delivery_assigned,fresh_delivery_scanned=f.delivery_scanned,
    fresh_delivery_completed=f.delivery_completed,fresh_delivery_impossible=f.delivery_impossible,
    fresh_delivery_pdd_miss=f.delivery_pdd_miss,fresh_delivery_total=f.delivery_total,
    fresh_delivery_complete_rate=f.delivery_complete_rate
  from public.meta_realtime_fresh_current f
  where c.batch_id=p_batch_id and f.batch_id=c.batch_id and f.meta_worker_key=c.meta_worker_key;

  select count(*) into v_current_count
  from public.meta_realtime_current
  where batch_id=p_batch_id;

  if v_current_count=0 then
    raise exception 'META batch has no current rows: %',p_batch_id;
  end if;

  insert into public.meta_realtime_final(
    batch_id,schedule_date,meta_work_date,camp_code,camp_name,wave,
    coupang_id,driver_name,driver_account_type,scheduled_routes,actual_routes,extra_routes,
    delivery_assigned,delivery_scanned,delivery_completed,delivery_impossible,delivery_pdd_miss,delivery_total,delivery_complete_rate,
    return_pending,return_collected,return_uncollected_raw,return_absent_raw,return_uncollected,return_total,return_attempt_rate,return_collection_rate,
    freshbag_pending,freshbag_collected,freshbag_uncollected,freshbag_total,freshbag_attempt_rate,freshbag_collection_rate,freshbag_peak_total,freshbag_peak_collection_rate,observed_routes,
    scan_started_at,delivery_started_at,delivery_completed_at,all_completed_at,first_seen_at,last_seen_at,
    delivery_done,return_done,freshbag_done,raw_payload,
    fresh_delivery_assigned,fresh_delivery_scanned,fresh_delivery_completed,fresh_delivery_impossible,fresh_delivery_pdd_miss,fresh_delivery_total,fresh_delivery_complete_rate,
    meta_worker_key,source_camp_code,all_done,share,fresh_miss,dawn_miss,driver_pk,
    actual_rounds,expected_rounds,
    round1_scan_started_at,round1_delivery_started_at,round1_completed_at,round1_completion_detected_at,round1_completion_method,
    round2_scan_started_at,round2_delivery_started_at,round2_completed_at,round2_completion_detected_at,round2_completion_method,
    round3_scan_started_at,round3_delivery_started_at,round3_completed_at,round3_completion_detected_at,round3_completion_method,
    completion_method,completion_detected_at,work_completed_at,
    finalized_at,created_at,updated_at,archive_reason
  )
  select
    batch_id,schedule_date,meta_work_date,camp_code,camp_name,wave,
    coupang_id,driver_name,driver_account_type,scheduled_routes,actual_routes,extra_routes,
    delivery_assigned,delivery_scanned,delivery_completed,delivery_impossible,delivery_pdd_miss,delivery_total,delivery_complete_rate,
    return_pending,return_collected,return_uncollected_raw,return_absent_raw,
    coalesce(return_uncollected,greatest(coalesce(return_uncollected_raw,0),coalesce(return_absent_raw,0))),
    return_total,return_attempt_rate,return_collection_rate,
    freshbag_pending,freshbag_collected,freshbag_uncollected,freshbag_total,freshbag_attempt_rate,freshbag_collection_rate,freshbag_peak_total,freshbag_peak_collection_rate,observed_routes,
    scan_started_at,delivery_started_at,delivery_completed_at,coalesce(work_completed_at,all_completed_at),first_seen_at,last_seen_at,
    delivery_done,return_done,freshbag_done,raw_payload,
    fresh_delivery_assigned,fresh_delivery_scanned,fresh_delivery_completed,fresh_delivery_impossible,fresh_delivery_pdd_miss,fresh_delivery_total,fresh_delivery_complete_rate,
    meta_worker_key,source_camp_code,all_done,share,fresh_miss,dawn_miss,driver_pk,
    current_round,expected_rounds,
    round1_scan_started_at,round1_delivery_started_at,round1_completed_at,round1_completion_detected_at,round1_completion_method,
    round2_scan_started_at,round2_delivery_started_at,round2_completed_at,round2_completion_detected_at,round2_completion_method,
    round3_scan_started_at,round3_delivery_started_at,round3_completed_at,round3_completion_detected_at,round3_completion_method,
    completion_method,completion_detected_at,work_completed_at,
    timezone('Asia/Seoul',now()),created_at,timezone('Asia/Seoul',now()),'completion_confirmed'
  from public.meta_realtime_current
  where batch_id=p_batch_id
  on conflict(batch_id,meta_worker_key) do update set
    coupang_id=excluded.coupang_id,
    driver_name=excluded.driver_name,
    driver_account_type=excluded.driver_account_type,
    scheduled_routes=excluded.scheduled_routes,
    actual_routes=excluded.actual_routes,
    extra_routes=excluded.extra_routes,
    delivery_assigned=excluded.delivery_assigned,
    delivery_scanned=excluded.delivery_scanned,
    delivery_completed=excluded.delivery_completed,
    delivery_impossible=excluded.delivery_impossible,
    delivery_pdd_miss=excluded.delivery_pdd_miss,
    delivery_total=excluded.delivery_total,
    delivery_complete_rate=excluded.delivery_complete_rate,
    return_pending=excluded.return_pending,
    return_collected=excluded.return_collected,
    return_uncollected_raw=excluded.return_uncollected_raw,
    return_absent_raw=excluded.return_absent_raw,
    return_uncollected=excluded.return_uncollected,
    return_total=excluded.return_total,
    return_attempt_rate=excluded.return_attempt_rate,
    return_collection_rate=excluded.return_collection_rate,
    freshbag_pending=excluded.freshbag_pending,
    freshbag_collected=excluded.freshbag_collected,
    freshbag_uncollected=excluded.freshbag_uncollected,
    freshbag_total=excluded.freshbag_total,
    freshbag_attempt_rate=excluded.freshbag_attempt_rate,
    freshbag_collection_rate=excluded.freshbag_collection_rate,
    freshbag_peak_total=excluded.freshbag_peak_total,
    freshbag_peak_collection_rate=excluded.freshbag_peak_collection_rate,
    observed_routes=excluded.observed_routes,
    archive_reason=excluded.archive_reason,
    scan_started_at=excluded.scan_started_at,
    delivery_started_at=excluded.delivery_started_at,
    delivery_completed_at=excluded.delivery_completed_at,
    all_completed_at=excluded.all_completed_at,
    last_seen_at=excluded.last_seen_at,
    delivery_done=excluded.delivery_done,
    return_done=excluded.return_done,
    freshbag_done=excluded.freshbag_done,
    raw_payload=excluded.raw_payload,
    fresh_delivery_assigned=excluded.fresh_delivery_assigned,
    fresh_delivery_scanned=excluded.fresh_delivery_scanned,
    fresh_delivery_completed=excluded.fresh_delivery_completed,
    fresh_delivery_impossible=excluded.fresh_delivery_impossible,
    fresh_delivery_pdd_miss=excluded.fresh_delivery_pdd_miss,
    fresh_delivery_total=excluded.fresh_delivery_total,
    fresh_delivery_complete_rate=excluded.fresh_delivery_complete_rate,
    source_camp_code=excluded.source_camp_code,
    all_done=excluded.all_done,
    share=excluded.share,
    fresh_miss=excluded.fresh_miss,
    dawn_miss=excluded.dawn_miss,
    driver_pk=excluded.driver_pk,
    actual_rounds=excluded.actual_rounds,
    expected_rounds=excluded.expected_rounds,
    round1_scan_started_at=excluded.round1_scan_started_at,
    round1_delivery_started_at=excluded.round1_delivery_started_at,
    round1_completed_at=excluded.round1_completed_at,
    round1_completion_detected_at=excluded.round1_completion_detected_at,
    round1_completion_method=excluded.round1_completion_method,
    round2_scan_started_at=excluded.round2_scan_started_at,
    round2_delivery_started_at=excluded.round2_delivery_started_at,
    round2_completed_at=excluded.round2_completed_at,
    round2_completion_detected_at=excluded.round2_completion_detected_at,
    round2_completion_method=excluded.round2_completion_method,
    round3_scan_started_at=excluded.round3_scan_started_at,
    round3_delivery_started_at=excluded.round3_delivery_started_at,
    round3_completed_at=excluded.round3_completed_at,
    round3_completion_detected_at=excluded.round3_completion_detected_at,
    round3_completion_method=excluded.round3_completion_method,
    completion_method=excluded.completion_method,
    completion_detected_at=excluded.completion_detected_at,
    work_completed_at=excluded.work_completed_at,
    finalized_at=excluded.finalized_at,
    updated_at=timezone('Asia/Seoul',now());

  select count(*) into v_final_count from public.meta_realtime_final where batch_id=p_batch_id;
  if v_final_count < v_current_count or exists(
    select 1 from public.meta_realtime_current c left join public.meta_realtime_final f
      on f.batch_id=c.batch_id and f.meta_worker_key=c.meta_worker_key
    where c.batch_id=p_batch_id and (f.id is null or f.last_seen_at is distinct from c.last_seen_at
      or f.schedule_date is distinct from c.schedule_date or f.wave is distinct from c.wave
      or f.actual_rounds is distinct from c.current_round or f.work_completed_at is distinct from c.work_completed_at)
  ) then raise exception 'Final snapshot identity/state mismatch; no current rows deleted'; end if;
  delete from public.meta_realtime_current where batch_id=p_batch_id;
  delete from public.meta_realtime_fresh_current f where f.batch_id=p_batch_id and exists(select 1 from public.meta_realtime_final z where z.batch_id=f.batch_id and z.meta_worker_key=f.meta_worker_key);

  update public.meta_realtime_batch
  set status='finalized',
      archive_reason='completion_confirmed',
      metrics_status='closed',
      metrics_closed_at=coalesce(metrics_closed_at,timezone('Asia/Seoul',now())),
      finalized_at=coalesce(finalized_at,timezone('Asia/Seoul',now())),
      completion_method=coalesce(completion_method,'work_completed'),
      completion_detected_at=coalesce(completion_detected_at,timezone('Asia/Seoul',now())),
      last_polled_at=coalesce(last_polled_at,timezone('Asia/Seoul',now())),
      poll_interval_seconds=300,
      next_poll_at=null,
      last_error=null,
      updated_at=timezone('Asia/Seoul',now())
  where id=p_batch_id;

  select count(*) into v_final_count
  from public.meta_realtime_final
  where batch_id=p_batch_id;

  v_cleanup:=public.tn_prune_finalized_realtime_history(p_batch_id,5000);
  return jsonb_build_object('ok',true,'already_finalized',false,'final_rows',v_final_count,'deleted_history_rows',coalesce((v_cleanup->>'deleted_history_rows')::bigint,0));
end;
$function$
;
REVOKE ALL ON FUNCTION public.meta_finalize_realtime_batch(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.meta_finalize_realtime_batch(uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.tn_archive_expired_realtime_batches(p_limit integer DEFAULT 5)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_batch public.meta_realtime_batch%rowtype;
  v_now timestamp without time zone:=timezone('Asia/Seoul',now());
  v_current integer;
  v_inserted integer;
  v_batches integer:=0;
  v_rows integer:=0;
  v_fresh integer:=0;
  v_deleted integer;
begin
  -- Conservative two-calendar-day cutoff. No active collection can be archived.
  for v_batch in
    select b.* from public.meta_realtime_batch b
    where b.schedule_date < v_now::date-1
      and b.status<>'finalized'
      and (b.collector_lock_until is null or b.collector_lock_until<now())
      and exists(select 1 from public.meta_realtime_current c where c.batch_id=b.id)
      and not exists(select 1 from public.meta_realtime_final f where f.batch_id=b.id)
    order by b.schedule_date,b.wave,b.id
    limit 1 -- one atomic batch per maintenance call; avoid REST statement timeout
    for update of b skip locked
  loop
    -- Recover observed peak allocations and route history before moving current.
    -- No fallback identities are merged: match only the exact batch/worker key.
    with peaks as (
      select h.meta_worker_key,max(coalesce(h.freshbag_total,0)) peak
      from public.meta_realtime_history h where h.batch_id=v_batch.id group by 1
    ), routes as (
      select h.meta_worker_key,array_agg(distinct x.route order by x.route) routes
      from public.meta_realtime_history h
      cross join lateral unnest(coalesce(h.actual_routes,array[]::text[])) x(route)
      where h.batch_id=v_batch.id and x.route is not null and x.route<>'' group by 1
    )
    update public.meta_realtime_current c set
      freshbag_peak_total=greatest(c.freshbag_peak_total,c.freshbag_total,coalesce(p.peak,0)),
      observed_routes=coalesce(c.observed_routes,array[]::text[])||coalesce(r.routes,array[]::text[])
    from peaks p left join routes r using(meta_worker_key)
    where c.batch_id=v_batch.id and c.meta_worker_key=p.meta_worker_key;

    -- Main data and fresh delivery metrics are saved in the same transaction.
    update public.meta_realtime_current c set
      fresh_delivery_assigned=f.delivery_assigned,fresh_delivery_scanned=f.delivery_scanned,
      fresh_delivery_completed=f.delivery_completed,fresh_delivery_impossible=f.delivery_impossible,
      fresh_delivery_pdd_miss=f.delivery_pdd_miss,fresh_delivery_total=f.delivery_total,
      fresh_delivery_complete_rate=f.delivery_complete_rate
    from public.meta_realtime_fresh_current f
    where c.batch_id=v_batch.id and f.batch_id=c.batch_id and f.meta_worker_key=c.meta_worker_key;
    select count(*) into v_current from public.meta_realtime_current where batch_id=v_batch.id;
    insert into public.meta_realtime_final
    select (jsonb_populate_record(null::public.meta_realtime_final,to_jsonb(c)||
      jsonb_build_object('actual_rounds',c.current_round,'finalized_at',v_now,'updated_at',v_now,
        'archive_reason','window_closed_unconfirmed'))).*
    from public.meta_realtime_current c where c.batch_id=v_batch.id;
    get diagnostics v_inserted=row_count;
    if v_inserted<>v_current or exists (
      select 1 from public.meta_realtime_current c
      left join public.meta_realtime_final f on f.batch_id=c.batch_id and f.meta_worker_key=c.meta_worker_key
      where c.batch_id=v_batch.id and (f.id is null or to_jsonb(f) is distinct from
        to_jsonb(jsonb_populate_record(null::public.meta_realtime_final,to_jsonb(c)||
          jsonb_build_object('actual_rounds',c.current_round,'finalized_at',v_now,'updated_at',v_now,
            'archive_reason','window_closed_unconfirmed'))))
    ) then raise exception 'Archive parity failed for batch %; no current rows removed',v_batch.id; end if;
    delete from public.meta_realtime_current where batch_id=v_batch.id;
    delete from public.meta_realtime_fresh_current f where f.batch_id=v_batch.id
      and exists(select 1 from public.meta_realtime_final z where z.batch_id=f.batch_id and z.meta_worker_key=f.meta_worker_key);
    get diagnostics v_deleted=row_count;
    v_fresh:=v_fresh+v_deleted;
    -- Archival does not fabricate completion times or completion counts.
    update public.meta_realtime_batch set status='finalized',metrics_status='closed',
      metrics_closed_at=coalesce(metrics_closed_at,v_now),finalized_at=coalesce(finalized_at,v_now),
      archive_reason='window_closed_unconfirmed',next_poll_at=null,updated_at=v_now
    where id=v_batch.id;
    v_batches:=v_batches+1;v_rows:=v_rows+v_inserted;
  end loop;
  return jsonb_build_object('ok',true,'archived_batches',v_batches,'archived_rows',v_rows,'matched_fresh_removed',v_fresh);
end;
$function$
;
REVOKE ALL ON FUNCTION public.tn_archive_expired_realtime_batches(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tn_archive_expired_realtime_batches(integer) TO service_role;
CREATE OR REPLACE FUNCTION public.tn_finalize_ready_realtime_batches(p_limit integer DEFAULT 1)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE v_batch uuid; v_result jsonb; v_now timestamp without time zone:=timezone('Asia/Seoul',now());
BEGIN
  SELECT b.id INTO v_batch FROM public.meta_realtime_batch b
  CROSS JOIN LATERAL (SELECT CASE WHEN b.wave='WAVE1' THEN (b.schedule_date+1)+time '08:00' ELSE b.schedule_date+time '23:59' END AS close_at) q
  WHERE b.status='completion_candidate' AND b.work_completed_at IS NOT NULL AND b.stable_complete_poll_count>=2
    AND v_now>=q.close_at AND b.last_polled_at>=q.close_at-interval '5 minutes'
    AND (b.collector_lock_until IS NULL OR b.collector_lock_until<now())
    AND EXISTS(SELECT 1 FROM public.meta_realtime_current c WHERE c.batch_id=b.id AND c.work_completed_at IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM public.meta_realtime_current c WHERE c.batch_id=b.id
      AND (c.scan_started_at IS NOT NULL OR c.delivery_assigned>0 OR c.delivery_scanned>0 OR c.delivery_completed>0 OR c.delivery_impossible>0 OR c.delivery_pdd_miss>0 OR c.return_pending>0 OR c.freshbag_pending>0)
      AND (c.work_completed_at IS NULL OR c.current_round<CASE WHEN b.wave='WAVE1' THEN 3 ELSE 2 END OR
        (CASE WHEN b.wave='WAVE1' THEN c.round3_delivery_started_at ELSE c.round2_delivery_started_at END) IS NULL))
  ORDER BY b.schedule_date,b.wave,b.id LIMIT 1 FOR UPDATE OF b SKIP LOCKED;
  IF v_batch IS NULL THEN RETURN jsonb_build_object('ok',true,'finalized_batches',0); END IF;
  v_result:=public.meta_finalize_realtime_batch(v_batch);
  RETURN jsonb_build_object('ok',true,'finalized_batches',1,'batch_id',v_batch,'result',v_result);
END;
$function$
;
REVOKE ALL ON FUNCTION public.tn_finalize_ready_realtime_batches(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tn_finalize_ready_realtime_batches(integer) TO service_role;
COMMIT;
