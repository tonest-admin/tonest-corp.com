-- Test-only fixture. Apply exclusively in an empty, isolated database.
create role anon; create role authenticated; create role service_role;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$select current_setting('request.jwt.claim.sub',true)::uuid$$;
create table private.mw_number_camps(source_id bigint primary key,camp text,mb_camp text,code text,numbering_url text,is_deleted boolean default false not null);
create table private.mw_number_routes(source_id bigint primary key,camp text,code text,full_code text,delivery_location_name text,delivery_location_address text,is_active boolean not null);
create table private.mw_number_state(id boolean primary key default true check(id),rev bigint,active boolean not null);
create table public.tonest_schedule(schedule_date date,camp text,wave text,route_label text,driver_name text,driver_display_name text,driver_owner_name text,driver_export_name text,driver_coupang_id text,driver_pk bigint,is_active boolean);
create table public.tonest_info(pk_id bigint,person_name text,is_resigned boolean,coupang_id text);
create table public.profiles(user_id uuid,display_name text,tonest_info_id bigint,status text);
create table public.tonest_route_info(camp text,route_code text,wave text,is_active boolean,delivery_location_name text,arrival_camp_id bigint);
create table public.camps_mirror(source_id bigint primary key,camp text,mb_camp text,numbering_url text,source_payload jsonb,source_updated_at timestamptz);
create table public.subsubroutes_mirror(source_id bigint primary key,camp text,code text,full_code text,delivery_location_name text,is_active boolean,source_updated_at timestamptz);
grant usage on schema private to authenticated;

