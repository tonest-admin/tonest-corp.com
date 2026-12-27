-- Apply after the validated private.mw_number_* receiver migrations.
-- No data mutation, user/profile expansion, or changes to the public driver RPC.
create index if not exists tn_mw_num_active_routes_camp
    on private.mw_number_routes (lower(btrim(camp))) where is_active;
create index if not exists tn_mw_num_active_camps_name
    on private.mw_number_camps (lower(btrim(camp))) where not is_deleted;

-- The existing Android fallback and iOS client call GET /camps.
-- Keep the full mirror separate from the reduced numbering feed.
create or replace function public.tn_numbering_camp_payloads()
returns table(source_payload jsonb)
language sql stable security definer set search_path = ''
as $payloads$
  with cfg as (
    select exists(select 1 from private.mw_number_state where id and active and rev>0) enabled
  ), rows_to_send as (
    select x.source_payload as payload, x.source_updated_at as ts,x.source_id as sid
    from public.camps_mirror x where not (select enabled from cfg)
    union all
    select coalesce(x.source_payload,'{}'::jsonb)
           || jsonb_build_object('id',c.source_id,'camp',c.camp,'mb_camp',c.mb_camp,'code',c.code,'numbering_url',c.numbering_url),
           x.source_updated_at,c.source_id
    from private.mw_number_camps c
    left join public.camps_mirror x on x.source_id=c.source_id
    where (select enabled from cfg) and not c.is_deleted
  )
  select payload from rows_to_send order by ts desc nulls last,sid desc
$payloads$;
revoke all on function public.tn_numbering_camp_payloads() from public,anon,authenticated;
grant execute on function public.tn_numbering_camp_payloads() to service_role;

-- The existing caller and security context are retained. The first branch
-- matches pre-cutover behavior while the feed is inactive or uninitialized.
CREATE OR REPLACE FUNCTION private.tn_numbering_context_impl(p_date date)
 RETURNS TABLE(schedule_date date, camp text, wave text, route_label text, driver_name text, driver_coupang_id text, tonest_info_id bigint, delivery_location_name text, numbering_url text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
with cfg as (
 select exists(select 1 from private.mw_number_state where id and active and rev>0) enabled
), me as (
 select p.user_id,p.display_name,
        coalesce(p.tonest_info_id,
        (select min(t.pk_id) from public.tonest_info t where btrim(t.person_name::text)=btrim(p.display_name) and t.is_resigned=false
         having count(*)=1)) as info_id
 from public.profiles p
 where p.user_id=auth.uid() and p.status='active'
 limit 1
), mine as (
 select distinct s.schedule_date,s.camp::text,s.wave::text,s.route_label::text,
 coalesce(nullif(btrim(s.driver_display_name),''),nullif(btrim(s.driver_name),''),m.display_name)::text driver_name,
 coalesce(nullif(btrim(s.driver_coupang_id),''), t.coupang_id::text,'')::text driver_coupang_id,
 m.info_id
 from me m
 join public.tonest_schedule s on s.schedule_date=p_date and s.is_active=true
 left join public.tonest_info t on t.pk_id=m.info_id
 where nullif(btrim(s.route_label),'') is not null and upper(btrim(s.route_label)) not in ('OFF','휴무')
 and ((m.info_id is not null and s.driver_pk=m.info_id)
      or (nullif(btrim(s.driver_coupang_id),'') is not null and t.coupang_id is not null
          and lower(btrim(s.driver_coupang_id))=lower(btrim(t.coupang_id)))
      or (m.display_name is not null and m.display_name <> '' and
          m.display_name = any(array[btrim(coalesce(s.driver_name,'')),btrim(coalesce(s.driver_display_name,'')),btrim(coalesce(s.driver_owner_name,'')),btrim(coalesce(s.driver_export_name,''))])))
)
select m.schedule_date,m.camp,m.wave,m.route_label,m.driver_name,m.driver_coupang_id,m.info_id,
       coalesce(local_loc.delivery_location_name,loc.delivery_location_name,'')::text,coalesce(cp.numbering_url,'')::text
from mine m
left join lateral (
  select min(candidate.delivery_location_name) as delivery_location_name
  from (
    select coalesce(nullif(btrim(t.delivery_location_name),''),nullif(btrim(c.mb_camp),'')) as delivery_location_name,
           case when regexp_replace(upper(t.route_code),'[^0-9A-Z]','','g')=regexp_replace(upper(m.route_label),'[^0-9A-Z]','','g') then 0 else 1 end as specificity
    from public.tonest_route_info t
    left join public.camps_mirror c on c.source_id=t.arrival_camp_id
    where t.is_active and lower(btrim(t.camp))=lower(btrim(m.camp))
      and (t.wave=m.wave or t.wave is null or btrim(t.wave)='')
      and regexp_replace(upper(t.route_code),'[^0-9A-Z]','','g')<>''
      and (regexp_replace(upper(t.route_code),'[^0-9A-Z]','','g')=regexp_replace(upper(m.route_label),'[^0-9A-Z]','','g')
        or regexp_replace(upper(m.route_label),'[^0-9A-Z]','','g') like regexp_replace(upper(t.route_code),'[^0-9A-Z]','','g')||'%')
  ) candidate
  where candidate.delivery_location_name is not null
  group by candidate.specificity
  having count(distinct regexp_replace(upper(candidate.delivery_location_name),'[^0-9A-Z가-힣]','','g'))=1
  order by candidate.specificity
  limit 1
) local_loc on true
left join lateral (
 select ss.delivery_location_name
 from public.subsubroutes_mirror ss
 cross join lateral (
  select regexp_replace(upper(coalesce(ss.full_code,ss.code,'')),'[^0-9A-Z]','','g') sc,
         regexp_replace(upper(coalesce(m.route_label,'')),'[^0-9A-Z]','','g') rc
 ) code
 where ss.is_active and lower(btrim(ss.camp))=lower(btrim(m.camp))
 and nullif(btrim(ss.delivery_location_name),'') is not null
 and (code.sc=code.rc or code.sc like code.rc||'%' or code.rc like code.sc||'%')
 order by case when code.sc=code.rc then 0 when code.rc like code.sc||'%' then 1 else 2 end,
 abs(length(code.sc)-length(code.rc)),ss.source_updated_at desc nulls last,ss.source_id desc
 limit 1
) loc on true
left join lateral (
 select c.numbering_url from public.camps_mirror c
 where lower(btrim(c.camp))=lower(btrim(m.camp))
 and nullif(btrim(c.numbering_url),'') is not null
 order by c.source_updated_at desc nulls last,c.source_id desc limit 1
) cp on true
where not (select enabled from cfg)
union all
select m.schedule_date,m.camp,m.wave,m.route_label,m.driver_name,m.driver_coupang_id,m.info_id,
       ctx.loc_name as delivery_location_name,coalesce(cp.numbering_url,'')::text as numbering_url
from mine m
-- Keep explicit per-wave TO:NEST arrival overrides. Do not resurrect a removed camp ID.
left join lateral (
  select min(candidate.delivery_location_name) as delivery_location_name
  from (
    select case when t.arrival_camp_id is null then nullif(btrim(t.delivery_location_name),'')
                when lower(btrim(c.camp))=lower(btrim(m.camp)) then coalesce(nullif(btrim(c.mb_camp),''),nullif(btrim(t.delivery_location_name),''))
           end as delivery_location_name,
           case when regexp_replace(upper(t.route_code),'[^0-9A-Z]','','g')=regexp_replace(upper(m.route_label),'[^0-9A-Z]','','g') then 0 else 1 end as specificity
    from public.tonest_route_info t
    left join private.mw_number_camps c on c.source_id=t.arrival_camp_id and not c.is_deleted
    where t.is_active and lower(btrim(t.camp))=lower(btrim(m.camp))
      and (t.wave=m.wave or t.wave is null or btrim(t.wave)='')
      and regexp_replace(upper(t.route_code),'[^0-9A-Z]','','g')<>''
      and (regexp_replace(upper(t.route_code),'[^0-9A-Z]','','g')=regexp_replace(upper(m.route_label),'[^0-9A-Z]','','g')
        or regexp_replace(upper(m.route_label),'[^0-9A-Z]','','g') like regexp_replace(upper(t.route_code),'[^0-9A-Z]','','g')||'%')
  ) candidate
  where candidate.delivery_location_name is not null
  group by candidate.specificity
  having count(distinct regexp_replace(upper(candidate.delivery_location_name),'[^0-9A-Z가-힣]','','g'))=1
  order by candidate.specificity
  limit 1
) local_loc on true
left join lateral (
  select min(mm.delivery_location_name) as delivery_location_name
  from (
    select btrim(ss.delivery_location_name) as delivery_location_name,
           case when sc=rc then 0 when rc like sc||'%' then 1 else 2 end as priority,
           abs(length(sc)-length(rc)) as distance
    from private.mw_number_routes ss
    cross join lateral (
      select regexp_replace(upper(coalesce(nullif(btrim(ss.full_code),''),ss.code,'')),'[^0-9A-Z]','','g') sc,
             regexp_replace(upper(coalesce(m.route_label,'')),'[^0-9A-Z]','','g') rc
    ) code
    where local_loc.delivery_location_name is null and ss.is_active
      and lower(btrim(ss.camp))=lower(btrim(m.camp))
      and nullif(btrim(ss.delivery_location_name),'') is not null and sc<>'' and rc<>''
      and (sc=rc or sc like rc||'%' or rc like sc||'%')
    order by priority,distance fetch first 1 row with ties
  ) mm
  having count(distinct regexp_replace(upper(mm.delivery_location_name),'[^0-9A-Z가-힣]','','g'))=1
) loc on true
cross join lateral (select coalesce(local_loc.delivery_location_name,loc.delivery_location_name,'')::text as loc_name) ctx
left join lateral (
  -- Match the mobile apps: prefer a unique mobile-specific URL, then a unique camp URL.
  select case when count(*) filter(where exact)>0
              then case when count(distinct link) filter(where exact)=1 then min(link) filter(where exact) end
              when count(distinct link)=1 then min(link) end as numbering_url
  from (
    select btrim(c.numbering_url) as link, mobile<>'' and mobile=arrival as exact
    from private.mw_number_camps c
    cross join lateral (
      select regexp_replace(replace(replace(regexp_replace(upper(coalesce(c.mb_camp,'')),'[^0-9A-Z가-힣]','','g'),'MOBILE',''),'CAMP',''),'MB$','') mobile,
             regexp_replace(replace(replace(regexp_replace(upper(ctx.loc_name),'[^0-9A-Z가-힣]','','g'),'MOBILE',''),'CAMP',''),'MB$','') arrival
    ) keys
    where not c.is_deleted and lower(btrim(c.camp))=lower(btrim(m.camp))
      and nullif(btrim(c.numbering_url),'') is not null
  ) links
) cp on true
where (select enabled from cfg)
order by 2,3,4
$function$;
revoke all on function private.tn_numbering_context_impl(date) from public,anon;
grant execute on function private.tn_numbering_context_impl(date) to authenticated;
