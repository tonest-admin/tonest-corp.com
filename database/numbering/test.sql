-- Run only against the isolated fixture and reader.sql.
begin;
set local request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
insert into public.profiles values(auth.uid(),'test-user',1,'active');
insert into public.tonest_info values(1,'test-user',false,'test-driver');
insert into public.tonest_schedule(schedule_date,camp,wave,route_label,driver_name,driver_pk,is_active) values
('2026-12-27','test','WAVE1','123A01','test-user',1,true),
('2026-12-27','test','WAVE1','999A','other-user',2,true);
insert into public.camps_mirror values(1,'test','old','https://forms.gle/old','{"camp":"test","address":"kept","numbering_url":"https://forms.gle/old"}',now());
insert into public.subsubroutes_mirror values(10,'test','123A','123A','old',true,now());
insert into private.mw_number_state values(true,0,true);
insert into private.mw_number_camps values
(1,'test','new','ABC','https://forms.gle/new',false),
(2,'test','other','XYZ','https://forms.gle/other',false);
insert into private.mw_number_routes values(10,'test','123A','123A','new','new address',true);
do $check$
declare d date:='2026-12-27'; n integer;
begin
  assert not has_function_privilege('anon','public.tn_numbering_camp_payloads()','execute');
  assert not has_function_privilege('authenticated','public.tn_numbering_camp_payloads()','execute');
  assert has_function_privilege('service_role','public.tn_numbering_camp_payloads()','execute');
  assert not has_function_privilege('anon','private.tn_numbering_context_impl(date)','execute');
  assert has_function_privilege('authenticated','private.tn_numbering_context_impl(date)','execute');
  assert (select delivery_location_name='old' and numbering_url='https://forms.gle/old' from private.tn_numbering_context_impl(d));
  assert (select source_payload->>'numbering_url'='https://forms.gle/old' from public.tn_numbering_camp_payloads());
  update private.mw_number_state set rev=1;
  assert (select count(*)=1 from private.tn_numbering_context_impl(d));
  assert (select delivery_location_name='new' and numbering_url='https://forms.gle/new' from private.tn_numbering_context_impl(d));
  assert (select count(*)=2 from public.tn_numbering_camp_payloads());
  assert (select source_payload->>'address'='kept' and source_payload->>'numbering_url'='https://forms.gle/new' from public.tn_numbering_camp_payloads() where source_payload->>'id'='1');
  assert (select source_payload->>'numbering_url'='https://forms.gle/other' from public.tn_numbering_camp_payloads() where source_payload->>'id'='2');
  insert into public.tonest_route_info values('test','123A','WAVE1',true,'other',2);
  assert (select delivery_location_name='other' and numbering_url='https://forms.gle/other' from private.tn_numbering_context_impl(d));
  update private.mw_number_camps set is_deleted=true where source_id=2;
  assert (select delivery_location_name='new' and numbering_url='https://forms.gle/new' from private.tn_numbering_context_impl(d));
  assert (select count(*)=1 from public.tn_numbering_camp_payloads());
  update private.mw_number_camps set is_deleted=false where source_id=2;
  update public.tonest_route_info set is_active=false;
  update private.mw_number_routes set is_active=false;
  assert (select delivery_location_name='' and numbering_url='' from private.tn_numbering_context_impl(d));
  update private.mw_number_camps set numbering_url=null;
  assert (select count(*)=0 from public.tn_numbering_camp_payloads() where source_payload->>'numbering_url' is not null);
  update private.mw_number_state set active=false;
  assert (select delivery_location_name='old' and numbering_url='https://forms.gle/old' from private.tn_numbering_context_impl(d));
  update public.profiles set status='pending';
  assert not exists(select 1 from private.tn_numbering_context_impl(d));
end $check$;
rollback;
