-- One-way per-project projection. No client table grants or shared service tokens.
set local lock_timeout='3s';
create schema if not exists private;
create table private.mw_number_state (
 id boolean primary key default true check(id), rev bigint not null default 0,
 active boolean not null default false, secret_id uuid,
 received_at timestamptz, last_digest text
);
insert into private.mw_number_state(id) values(true);
create table private.mw_number_camps (
 source_id bigint primary key check(source_id>0),camp text,mb_camp text,code text,numbering_url text,
 is_deleted boolean not null default false, link_changed boolean not null default false,
 constraint mw_number_form_url check (numbering_url is null or (
    length(numbering_url)<=4096 and numbering_url ~ '^https://(docs[.]google[.]com/forms/|forms[.]gle/)[^[:space:][:cntrl:]]+$'
    and strpos(numbering_url,chr(92))=0))
);
create table private.mw_number_routes (
 source_id bigint primary key check(source_id>0),camp text,code text,full_code text,
 delivery_location_name text, delivery_location_address text,is_active boolean not null
);
alter table private.mw_number_camps enable row level security;
alter table private.mw_number_routes enable row level security;
alter table private.mw_number_state enable row level security;
revoke all on private.mw_number_camps,private.mw_number_routes,private.mw_number_state from public,anon,authenticated,service_role;
create function private.mw_number_digest() returns text
language sql stable set search_path='' as $$
 select encode(sha256(convert_to(jsonb_build_object(
   'c',coalesce((select jsonb_object_agg(source_id,jsonb_build_array(camp,mb_camp,code,numbering_url,is_deleted,link_changed)) from private.mw_number_camps),'{}'::jsonb),
   'r',coalesce((select jsonb_object_agg(source_id,jsonb_build_array(camp,code,full_code,delivery_location_name,delivery_location_address,is_active)) from private.mw_number_routes),'{}'::jsonb)
 )::text,'UTF8')),'hex')
$$;
revoke all on function private.mw_number_digest() from public,anon,authenticated,service_role;
-- The PostgREST request role is not a credential. Require a separate channel key
-- in Vault. Verify the signed envelope before locking or writing any application row.
create function private.mw_number_apply(packet jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 sig text:=nullif(current_setting('request.headers',true),'')::jsonb->>'x-mw-signature';
 v_rev bigint; expected text; sid uuid; incoming bigint; full_image boolean; actual text;
begin
 if sig is null or sig !~ '^[0-9a-f]{64}$' or packet is null or octet_length(packet::text)>2000000 then
   raise exception 'channel denied' using errcode='42501';
 end if;
 select s.secret_id,encode(extensions.hmac(packet::text,k.decrypted_secret,'sha256'),'hex')
   into sid,expected from private.mw_number_state s join vault.decrypted_secrets k on k.id=s.secret_id where s.id;
 if expected is null or sha256(convert_to(sig,'UTF8')) <> sha256(convert_to(expected,'UTF8'))
    or coalesce(abs(extract(epoch from clock_timestamp())-(packet->>'iat')::bigint),999)>300 then
   raise exception 'channel denied' using errcode='42501';
 end if;
 select rev into strict v_rev from private.mw_number_state where id and secret_id=sid for update;
 incoming:=(packet->>'rev')::bigint;
 full_image:=(packet->>'full')::boolean;
 if packet->>'v' is distinct from '1' or incoming is null or full_image is null
    or jsonb_typeof(packet->'c') is distinct from 'object' or jsonb_typeof(packet->'r') is distinct from 'object'
    or length(packet->>'digest') is distinct from 64 then raise exception 'invalid packet'; end if;
 if incoming<=v_rev then
    actual:=private.mw_number_digest();
    return jsonb_build_object('rev',v_rev,'ok',incoming=v_rev and packet->>'digest'=actual,'digest',actual);
 end if;
 if not full_image and (v_rev=0 or (packet->>'base')::bigint is distinct from v_rev) then
   return jsonb_build_object('ok',false,'rev',v_rev,'repair',true);
 end if;
 if full_image and (packet->'c'='{}'::jsonb or packet->'r'='{}'::jsonb) then raise exception 'empty snapshot'; end if;
 -- A failed digest rolls back all changes including local rename tracking.
 begin
   if full_image then
     delete from private.mw_number_routes where not ((packet->'r') ? source_id::text);
     delete from private.mw_number_camps where not ((packet->'c') ? source_id::text);
   end if;
   insert into private.mw_number_camps as c(source_id,camp,mb_camp,code,numbering_url,is_deleted,link_changed)
    select key::bigint,value->>0,value->>1,value->>2,value->>3,(value->>4)::boolean,(value->>5)::boolean
    from jsonb_each(packet->'c')
   on conflict(source_id) do update set camp=excluded.camp,mb_camp=excluded.mb_camp,code=excluded.code,
   numbering_url=excluded.numbering_url,is_deleted=excluded.is_deleted,link_changed=excluded.link_changed
   where c is distinct from excluded;
   insert into private.mw_number_routes as r(source_id,camp,code,full_code,delivery_location_name,delivery_location_address,is_active)
    select key::bigint,value->>0,value->>1,value->>2,value->>3,value->>4,(value->>5)::boolean
    from jsonb_each(packet->'r')
   on conflict(source_id) do update set camp=excluded.camp,code=excluded.code,full_code=excluded.full_code,
   delivery_location_name=excluded.delivery_location_name,delivery_location_address=excluded.delivery_location_address,
   is_active=excluded.is_active where r is distinct from excluded;
   actual:=private.mw_number_digest();
   if actual is distinct from packet->>'digest' then raise exception 'drift' using errcode='P0480'; end if;
   update private.mw_number_state set rev=incoming,received_at=clock_timestamp(),last_digest=actual where id;
 exception when sqlstate 'P0480' then
   return jsonb_build_object('ok',false,'rev',v_rev,'repair',true);
 end;
 return jsonb_build_object('ok',true,'rev',incoming,'digest',actual);
end $$;
revoke all on function private.mw_number_apply(jsonb) from public,anon,authenticated,service_role;
grant execute on function private.mw_number_apply(jsonb) to anon;
-- Parsed SQL body resolves the private function without granting schema usage.
create function public.mw_receive_numbering(packet jsonb) returns jsonb
language sql volatile security invoker set search_path=''
begin atomic
 select private.mw_number_apply(packet);
end;
revoke all on function public.mw_receive_numbering(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.mw_receive_numbering(jsonb) to anon;
notify pgrst,'reload schema';
