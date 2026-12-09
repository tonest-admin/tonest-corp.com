-- TO:NEST payout schema port; structure only, no imported business records.
SET LOCAL search_path TO public, extensions;
CREATE OR REPLACE FUNCTION public.tn_normalize_bizno(v text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select nullif(regexp_replace(coalesce(v,''), '\D', '', 'g'), '');
$function$;
REVOKE ALL ON FUNCTION public.tn_normalize_bizno(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tn_normalize_bizno(text) TO service_role;
ALTER TABLE public.tonest_info ADD COLUMN IF NOT EXISTS team_leader_fixed_allowance bigint NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS team_leader_unit_allowance bigint NOT NULL DEFAULT 0;
CREATE TABLE public.tn_dragon_car (
id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
vendor_id uuid,
order_date date,
order_name text,
order_vendor text,
camp text,
wave text,
route text,
price numeric(12,2),
settlement_day text,
delivery_driver text,
parcel integer DEFAULT 0 NOT NULL,
return_count integer DEFAULT 0 NOT NULL,
settlement_month text,
dragon_car_id text,
dragon_car_pw text,
tax_invoice boolean DEFAULT false NOT NULL,
payment_confirm boolean DEFAULT false NOT NULL,
dragon_car_note text,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
amount numeric,
freshbag_amount numeric(12,0) DEFAULT 0 NOT NULL,
split_mode text DEFAULT 'none'::text NOT NULL,
CONSTRAINT dragon_car_freshbag_amount_check CHECK ((freshbag_amount >= (0)::numeric)),
CONSTRAINT dragon_car_parcel_check CHECK ((parcel >= 0)),
CONSTRAINT dragon_car_pkey PRIMARY KEY (id),
CONSTRAINT dragon_car_return_count_check CHECK ((return_count >= 0)),
CONSTRAINT dragon_car_split_mode_check CHECK ((split_mode = ANY (ARRAY['none'::text, 'half'::text, 'allocated'::text])))
);
ALTER TABLE public.tn_dragon_car ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tn_dragon_car FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.tn_dragon_car TO service_role;
REVOKE ALL ON SEQUENCE public.tn_dragon_car_id_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE,SELECT ON SEQUENCE public.tn_dragon_car_id_seq TO service_role;
CREATE TABLE public.tn_dragon_car_subtraction (
id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
dragon_car_id bigint NOT NULL,
name text,
subtraction_price numeric(12,2) DEFAULT 0 NOT NULL,
subtraction_item text,
subtraction_account text,
subtraction_bank text,
subtraction_bank_name text,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now(),
subtraction_confirm boolean DEFAULT false NOT NULL,
payment_confirm boolean DEFAULT false NOT NULL,
CONSTRAINT tn_dragon_car_subtraction_pkey PRIMARY KEY (id),
CONSTRAINT tn_dragon_car_subtraction_price_check CHECK ((subtraction_price >= (0)::numeric))
);
ALTER TABLE public.tn_dragon_car_subtraction ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tn_dragon_car_subtraction FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.tn_dragon_car_subtraction TO service_role;
REVOKE ALL ON SEQUENCE public.tn_dragon_car_subtraction_id_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE,SELECT ON SEQUENCE public.tn_dragon_car_subtraction_id_seq TO service_role;
CREATE TABLE public.tn_payout_assignments (
id uuid DEFAULT gen_random_uuid() NOT NULL,
settlement_month date NOT NULL,
source_id text NOT NULL,
target_kind text DEFAULT 'driver'::text NOT NULL,
target_driver_id bigint,
delivery_date date,
reason text NOT NULL,
created_at timestamp with time zone DEFAULT now() NOT NULL,
created_by uuid,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
updated_by uuid,
vendor_company text,
vendor_bank text,
vendor_account text,
vendor_amount numeric(14,0),
split_driver_ids bigint[] DEFAULT ARRAY[]::bigint[] NOT NULL,
CONSTRAINT tn_payout_assignments_pkey PRIMARY KEY (id),
CONSTRAINT tn_payout_assignments_reason_check CHECK (((length(btrim(reason)) >= 1) AND (length(btrim(reason)) <= 1000))),
CONSTRAINT tn_payout_assignments_source_id_check CHECK (((length(btrim(source_id)) > 0) AND (source_id = lower(btrim(source_id))) AND (source_id !~ '@df$'::text))),
CONSTRAINT tn_payout_assignments_target_check CHECK ((((target_kind = 'driver'::text) AND (target_driver_id IS NOT NULL)) OR ((target_kind = ANY (ARRAY['company'::text, 'heroes'::text, 'split'::text])) AND (target_driver_id IS NULL)))),
CONSTRAINT tn_payout_assignments_target_kind_check CHECK ((target_kind = ANY (ARRAY['driver'::text, 'company'::text, 'heroes'::text, 'split'::text]))),
CONSTRAINT tn_payout_heroes_fields_check CHECK ((((target_kind <> 'heroes'::text) AND (vendor_company IS NULL) AND (vendor_bank IS NULL) AND (vendor_account IS NULL) AND (vendor_amount IS NULL)) OR ((target_kind = 'heroes'::text) AND (delivery_date IS NOT NULL) AND (source_id !~ '[[:space:]/]'::text) AND (vendor_company IS NOT NULL) AND ((length(btrim(vendor_company)) >= 1) AND (length(btrim(vendor_company)) <= 200)) AND (vendor_bank IS NOT NULL) AND ((length(btrim(vendor_bank)) >= 1) AND (length(btrim(vendor_bank)) <= 100)) AND (vendor_account IS NOT NULL) AND ((length(btrim(vendor_account)) >= 1) AND (length(btrim(vendor_account)) <= 100)) AND (vendor_amount IS NOT NULL) AND (vendor_amount >= (0)::numeric)))),
CONSTRAINT tn_payout_split_fields_check CHECK ((((target_kind = 'split'::text) AND (delivery_date IS NOT NULL) AND ((cardinality(split_driver_ids) >= 1) AND (cardinality(split_driver_ids) <= 19)) AND (array_position(split_driver_ids, NULL::bigint) IS NULL)) OR ((target_kind <> 'split'::text) AND (cardinality(split_driver_ids) = 0))))
);
ALTER TABLE public.tn_payout_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tn_payout_assignments FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.tn_payout_assignments TO service_role;
CREATE TABLE public.tn_payout_audit_log (
id bigint GENERATED BY DEFAULT AS IDENTITY NOT NULL,
settlement_month date,
actor_id uuid,
action text NOT NULL,
before_data jsonb,
after_data jsonb,
created_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT tn_payout_audit_log_pkey PRIMARY KEY (id)
);
ALTER TABLE public.tn_payout_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tn_payout_audit_log FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.tn_payout_audit_log TO service_role;
REVOKE ALL ON SEQUENCE public.tn_payout_audit_log_id_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE,SELECT ON SEQUENCE public.tn_payout_audit_log_id_seq TO service_role;
CREATE TABLE public.tn_payout_fixed_costs (
id bigint GENERATED BY DEFAULT AS IDENTITY NOT NULL,
description text NOT NULL,
amount numeric(18,2) NOT NULL,
CONSTRAINT tn_payout_fixed_costs_amount_check CHECK ((amount >= (0)::numeric)),
CONSTRAINT tn_payout_fixed_costs_description_check CHECK (((length(btrim(description)) >= 1) AND (length(btrim(description)) <= 200))),
CONSTRAINT tn_payout_fixed_costs_pkey PRIMARY KEY (id)
);
ALTER TABLE public.tn_payout_fixed_costs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tn_payout_fixed_costs FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.tn_payout_fixed_costs TO service_role;
REVOKE ALL ON SEQUENCE public.tn_payout_fixed_costs_id_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE,SELECT ON SEQUENCE public.tn_payout_fixed_costs_id_seq TO service_role;
CREATE TABLE public.tn_payout_months (
settlement_month date NOT NULL,
input_revision integer DEFAULT 0 NOT NULL,
status text DEFAULT 'draft'::text NOT NULL,
current_run_id uuid,
settings jsonb DEFAULT '{}'::jsonb NOT NULL,
costs jsonb DEFAULT '[]'::jsonb NOT NULL,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
updated_by uuid,
confirmed_at timestamp with time zone,
confirmed_by uuid,
quantity_run_id uuid,
quantity_confirmed_at timestamp with time zone,
quantity_confirmed_by uuid,
CONSTRAINT tn_payout_months_costs_check CHECK ((jsonb_typeof(costs) = 'array'::text)),
CONSTRAINT tn_payout_months_input_revision_check CHECK ((input_revision >= 0)),
CONSTRAINT tn_payout_months_pkey PRIMARY KEY (settlement_month),
CONSTRAINT tn_payout_months_settings_check CHECK ((jsonb_typeof(settings) = 'object'::text)),
CONSTRAINT tn_payout_months_settlement_month_check CHECK ((EXTRACT(day FROM settlement_month) = (1)::numeric)),
CONSTRAINT tn_payout_months_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'confirmed'::text]))),
CONSTRAINT tn_payout_quantity_confirmation_fields CHECK ((((quantity_run_id IS NULL) AND (quantity_confirmed_at IS NULL) AND (quantity_confirmed_by IS NULL)) OR ((quantity_run_id IS NOT NULL) AND (quantity_confirmed_at IS NOT NULL) AND (quantity_confirmed_by IS NOT NULL))))
);
ALTER TABLE public.tn_payout_months ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tn_payout_months FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.tn_payout_months TO service_role;
CREATE TABLE public.tn_payout_runs (
id uuid DEFAULT gen_random_uuid() NOT NULL,
settlement_month date NOT NULL,
version integer NOT NULL,
input_revision integer NOT NULL,
source_fingerprint text NOT NULL,
engine_version text NOT NULL,
payload jsonb NOT NULL,
created_at timestamp with time zone DEFAULT now() NOT NULL,
created_by uuid NOT NULL,
CONSTRAINT tn_payout_runs_payload_check CHECK ((jsonb_typeof(payload) = 'object'::text)),
CONSTRAINT tn_payout_runs_pkey PRIMARY KEY (id),
CONSTRAINT tn_payout_runs_settlement_month_version_key UNIQUE (settlement_month, version),
CONSTRAINT tn_payout_runs_version_check CHECK ((version > 0))
);
ALTER TABLE public.tn_payout_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tn_payout_runs FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.tn_payout_runs TO service_role;
CREATE TABLE public.tn_vendors (
id uuid DEFAULT gen_random_uuid() NOT NULL,
vendor_code text NOT NULL,
name text NOT NULL,
business_number text,
created_at timestamp with time zone DEFAULT now() NOT NULL,
nickname text,
CONSTRAINT vendors_pkey PRIMARY KEY (id),
CONSTRAINT vendors_vendor_code_key UNIQUE (vendor_code)
);
ALTER TABLE public.tn_vendors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tn_vendors FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.tn_vendors TO service_role;
ALTER TABLE public.tn_dragon_car ADD CONSTRAINT dragon_car_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES tn_vendors(id) ON DELETE SET NULL;
CREATE INDEX idx_dragon_car_order_date ON public.tn_dragon_car USING btree (order_date);
CREATE INDEX idx_dragon_car_order_vendor ON public.tn_dragon_car USING btree (order_vendor);
CREATE INDEX idx_dragon_car_settlement_month ON public.tn_dragon_car USING btree (settlement_month);
CREATE INDEX idx_dragon_car_delivery_driver ON public.tn_dragon_car USING btree (delivery_driver);
CREATE INDEX idx_dragon_car_route ON public.tn_dragon_car USING btree (route);
CREATE INDEX dragon_car_vendor_id_idx ON public.tn_dragon_car USING btree (vendor_id);
CREATE INDEX dragon_car_order_date_idx ON public.tn_dragon_car USING btree (order_date DESC);
ALTER TABLE public.tn_dragon_car_subtraction ADD CONSTRAINT tn_dragon_car_subtraction_dragon_car_id_fkey FOREIGN KEY (dragon_car_id) REFERENCES tn_dragon_car(id) ON DELETE CASCADE;
CREATE INDEX idx_tn_dragon_car_subtraction_dragon_car_id ON public.tn_dragon_car_subtraction USING btree (dragon_car_id);
CREATE INDEX idx_tn_dragon_car_subtraction_name ON public.tn_dragon_car_subtraction USING btree (name);
CREATE INDEX idx_tn_dragon_car_subtraction_created_at ON public.tn_dragon_car_subtraction USING btree (created_at DESC);
CREATE INDEX idx_tn_dragon_car_subtraction_subtraction_confirm ON public.tn_dragon_car_subtraction USING btree (subtraction_confirm);
CREATE INDEX idx_tn_dragon_car_subtraction_payment_confirm ON public.tn_dragon_car_subtraction USING btree (payment_confirm);
ALTER TABLE public.tn_payout_assignments ADD CONSTRAINT tn_payout_assignments_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id);
ALTER TABLE public.tn_payout_assignments ADD CONSTRAINT tn_payout_assignments_settlement_month_fkey FOREIGN KEY (settlement_month) REFERENCES tn_payout_months(settlement_month);
ALTER TABLE public.tn_payout_assignments ADD CONSTRAINT tn_payout_assignments_target_driver_id_fkey FOREIGN KEY (target_driver_id) REFERENCES tonest_info(pk_id);
ALTER TABLE public.tn_payout_assignments ADD CONSTRAINT tn_payout_assignments_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id);
CREATE INDEX tn_payout_assignments_month_source_idx ON public.tn_payout_assignments USING btree (settlement_month, source_id);
CREATE INDEX tn_payout_assignments_target_idx ON public.tn_payout_assignments USING btree (target_driver_id);
CREATE UNIQUE INDEX tn_payout_assignment_account_day_uq ON public.tn_payout_assignments USING btree (settlement_month, source_id, delivery_date) NULLS NOT DISTINCT;
ALTER TABLE public.tn_payout_audit_log ADD CONSTRAINT tn_payout_audit_log_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES auth.users(id);
CREATE INDEX tn_payout_audit_month_idx ON public.tn_payout_audit_log USING btree (settlement_month, created_at DESC);
ALTER TABLE public.tn_payout_months ADD CONSTRAINT tn_payout_month_current_run_fk FOREIGN KEY (current_run_id) REFERENCES tn_payout_runs(id);
ALTER TABLE public.tn_payout_months ADD CONSTRAINT tn_payout_months_confirmed_by_fkey FOREIGN KEY (confirmed_by) REFERENCES auth.users(id);
ALTER TABLE public.tn_payout_months ADD CONSTRAINT tn_payout_months_quantity_confirmed_by_fkey FOREIGN KEY (quantity_confirmed_by) REFERENCES auth.users(id);
ALTER TABLE public.tn_payout_months ADD CONSTRAINT tn_payout_months_quantity_run_id_fkey FOREIGN KEY (quantity_run_id) REFERENCES tn_payout_runs(id);
ALTER TABLE public.tn_payout_months ADD CONSTRAINT tn_payout_months_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id);
CREATE INDEX tn_payout_month_quantity_run_idx ON public.tn_payout_months USING btree (quantity_run_id) WHERE (quantity_run_id IS NOT NULL);
CREATE INDEX tn_payout_month_quantity_actor_idx ON public.tn_payout_months USING btree (quantity_confirmed_by) WHERE (quantity_confirmed_by IS NOT NULL);
ALTER TABLE public.tn_payout_runs ADD CONSTRAINT tn_payout_runs_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id);
ALTER TABLE public.tn_payout_runs ADD CONSTRAINT tn_payout_runs_settlement_month_fkey FOREIGN KEY (settlement_month) REFERENCES tn_payout_months(settlement_month);
CREATE UNIQUE INDEX vendors_business_number_norm_uk ON public.tn_vendors USING btree (public.tn_normalize_bizno(business_number)) WHERE (business_number IS NOT NULL);
CREATE UNIQUE INDEX vendors_business_number_uq ON public.tn_vendors USING btree (business_number);
CREATE INDEX idx_vendors_business_number ON public.tn_vendors USING btree (business_number);
CREATE INDEX idx_vendors_nickname ON public.tn_vendors USING btree (nickname);
CREATE OR REPLACE FUNCTION private.tn_payout_allowed_user(p_user uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$ SELECT p_user IS NOT NULL AND EXISTS (SELECT 1 FROM public.profiles p JOIN auth.users u ON u.id=p.user_id WHERE p.user_id=p_user AND p.role='super_admin' AND p.status='active' AND u.deleted_at IS NULL AND u.email_confirmed_at IS NOT NULL AND (u.banned_until IS NULL OR u.banned_until<=now())); $function$;
REVOKE ALL ON FUNCTION private.tn_payout_allowed_user(p_user uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION private.tn_payout_can_access_internal()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 SELECT private.tn_payout_allowed_user(auth.uid())
 AND EXISTS (SELECT 1 FROM auth.sessions s
             WHERE s.user_id=auth.uid()
               AND s.id::text=(auth.jwt()->>'session_id'));
$function$;
REVOKE ALL ON FUNCTION private.tn_payout_can_access_internal() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.tn_payout_can_access_internal() TO authenticated;
CREATE OR REPLACE FUNCTION private.tn_payout_require_access()
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ BEGIN
 IF NOT private.tn_payout_can_access_internal() THEN
   RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='PAYOUT_ACCESS_DENIED';
 END IF;
END $function$;
REVOKE ALL ON FUNCTION private.tn_payout_require_access() FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION private.tn_payout_access_internal()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ BEGIN
 PERFORM private.tn_payout_require_access();
 RETURN jsonb_build_object('allowed',true,'user_id',auth.uid(),
   'session_id',auth.jwt()->>'session_id',
   'email',(SELECT email FROM auth.users WHERE id=auth.uid()));
END $function$;
REVOKE ALL ON FUNCTION private.tn_payout_access_internal() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.tn_payout_access_internal() TO authenticated;
CREATE OR REPLACE FUNCTION private.tn_payout_drivers_internal(p_month date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 WITH ids AS (
   SELECT DISTINCT regexp_replace(lower(btrim(coalesce(id,''))),'@df$','') v
   FROM public.tonest_account
   WHERE date_year=extract(year FROM p_month)::integer AND date_month=extract(month FROM p_month)::integer
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'pk_id',d.pk_id,'person_name',d.person_name,'position_title',d.position_title,
  'camp_code',d.camp_code,'wave',d.wave,
  'coupang_id',btrim(split_part(coalesce(d.coupang_id,''),'/',1)),
  'alias_ids',coalesce((SELECT jsonb_agg(DISTINCT x.v ORDER BY x.v)
      FROM regexp_split_to_table(lower(coalesce(d.sub_account_info,'')),'[[:space:],/;]+') t(token)
      CROSS JOIN LATERAL (SELECT regexp_replace(t.token,'@df$','') v) x
      JOIN ids ON ids.v=x.v
      WHERE x.v ~ '^[a-z0-9_.-]+$'),'[]'::jsonb),
  'fixed_commission_amount',d.fixed_commission_amount,'fixed_unit_price',d.fixed_unit_price,
  'team_leader_fixed_allowance',d.team_leader_fixed_allowance,'team_leader_unit_allowance',d.team_leader_unit_allowance,
  'hire_date',d.hire_date,'resignation_scheduled_date',d.resignation_scheduled_date,
  'employment_accident_insurance',d.employment_accident_insurance,'dragon_car_commission',d.dragon_car_commission,
  'is_resigned',d.is_resigned,'contact_phone',d.contact_phone,
  'vehicle_plate_number',d.vehicle_plate_number,
  'transport_qualification_number',d.transport_qualification_number,
  'payroll_bank_name',d.payroll_bank_name,'payroll_account_number',d.payroll_account_number,
  'business_name',d.business_name,'business_registration_number',d.business_registration_number
 ) ORDER BY d.pk_id),'[]'::jsonb) FROM public.tonest_info d;
$function$;
REVOKE ALL ON FUNCTION private.tn_payout_drivers_internal(p_month date) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION private.tn_payout_collect_internal(p_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ DECLARE result jsonb; BEGIN
 IF p_month IS NULL OR extract(day FROM p_month)<>1 THEN RAISE EXCEPTION 'INVALID_MONTH'; END IF;
 -- An uninitialized month can be previewed with the same defaults as init, without writing rows.
 IF (SELECT count(*) FROM public.tonest_account WHERE date_year=extract(year FROM p_month)::integer
     AND date_month=extract(month FROM p_month)::integer)>50000 THEN RAISE EXCEPTION 'SOURCE_ROW_LIMIT_EXCEEDED'; END IF;
 SELECT jsonb_build_object(
  'month',to_char(p_month,'YYYY-MM'),
  'input_revision',coalesce(m.input_revision,0),'previous_run_id',m.current_run_id,
  'settings',coalesce(m.settings,'{}'::jsonb),'costs',coalesce(m.costs,(SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM public.tn_payout_fixed_costs c),'[]'::jsonb),
  'drivers',private.tn_payout_drivers_internal(p_month),
  'assignments',coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id)
     FROM public.tn_payout_assignments a WHERE a.settlement_month=p_month),'[]'::jsonb),
  'rows',coalesce((SELECT jsonb_agg(to_jsonb(a)||jsonb_build_object('row_key',
       md5((to_jsonb(a)-'row_id'-'created_at'-'updated_at'-'created_by'-'updated_by')::text)) ORDER BY a.row_id)
     FROM public.tonest_account a WHERE a.date_year=extract(year FROM p_month)::integer
       AND a.date_month=extract(month FROM p_month)::integer),'[]'::jsonb),
  'routes',coalesce((SELECT jsonb_agg(jsonb_build_object('seq',r.id,'camp',r.camp,'route',r.route_code,'wave',r.wave,'fixed_price',NULL,'backup_price',NULL) ORDER BY r.id) FROM public.tonest_route_info r),'[]'::jsonb),
  'rate_periods',jsonb_build_array(jsonb_build_object('period_code','2025','effective_from','2025-01-01','effective_to','2026-05-31'),jsonb_build_object('period_code','2026','effective_from','2026-06-01','effective_to','2027-05-31')),
  'period_rates',coalesce((SELECT jsonb_agg(jsonb_build_object('route_seq',r.id,'period_code',j.key,'fixed_price',nullif(regexp_replace(coalesce(j.value->>'fixed_price',''),'[,[:space:]]','','g'),''),'backup_price',nullif(regexp_replace(coalesce(j.value->>'backup_price',''),'[,[:space:]]','','g'),'')) ORDER BY r.id,j.key) FROM public.tonest_route_info r CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(r.rates)='object' THEN r.rates ELSE '{}'::jsonb END) j WHERE j.key IN ('2025','2026')),'[]'::jsonb),
  'numbering',coalesce((SELECT jsonb_agg(jsonb_build_object('id',n.id,'driver_id',n.tonest_info_id,
    'coupang_id',n.coupang_id,'date',(n.requested_at AT TIME ZONE 'Asia/Seoul')::date,
    'type',n.request_type,'quantity',n.quantity,'camp',n.camp) ORDER BY n.requested_at,n.id)
    FROM public.numbering_requests n WHERE n.settlement_month=to_char(p_month,'YYYY-MM')),'[]'::jsonb),
  'dragon_reference',coalesce((SELECT jsonb_agg(jsonb_build_object('id',d.id,'driver_name',d.delivery_driver,
    'date',d.order_date,'camp',d.camp,'wave',d.wave,'route',d.route,'parcel',d.parcel,
    'return_count',d.return_count,'price',d.price,'amount',d.amount,'tax_invoice',d.tax_invoice,'settlement_month',d.settlement_month)
    || CASE WHEN d.split_mode<>'none' THEN jsonb_build_object('split_mode',d.split_mode,'source_id',d.dragon_car_id) ELSE '{}'::jsonb END
    || CASE WHEN d.freshbag_amount <> 0 THEN jsonb_build_object('freshbag_amount',d.freshbag_amount) ELSE '{}'::jsonb END
    || CASE WHEN EXISTS (SELECT 1 FROM public.tn_dragon_car_subtraction s WHERE s.dragon_car_id=d.id) THEN jsonb_build_object('subtractions',(SELECT jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'amount',s.subtraction_price,'item',s.subtraction_item) ORDER BY s.id) FROM public.tn_dragon_car_subtraction s WHERE s.dragon_car_id=d.id)) ELSE '{}'::jsonb END
    ORDER BY d.id) FROM public.tn_dragon_car d
    WHERE regexp_replace(coalesce(d.settlement_month,''),'[^0-9]','','g') IN
      (to_char(p_month,'YYYYMM'),to_char(p_month,'YYMM')) OR d.order_date BETWEEN (p_month-interval '1 month'+interval '25 days')::date AND p_month+24),'[]'::jsonb)
 ) INTO result FROM (SELECT p_month AS settlement_month) requested
 LEFT JOIN public.tn_payout_months m ON m.settlement_month=requested.settlement_month;
 RETURN result;
END $function$;
REVOKE ALL ON FUNCTION private.tn_payout_collect_internal(p_month date) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION private.tn_payout_inputs_internal(p_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ DECLARE d jsonb; BEGIN
 PERFORM private.tn_payout_require_access();
 d:=private.tn_payout_collect_internal(p_month);
 RETURN d||jsonb_build_object('source_fingerprint',md5((d-'previous_run_id')::text));
END $function$;
REVOKE ALL ON FUNCTION private.tn_payout_inputs_internal(p_month date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.tn_payout_inputs_internal(p_month date) TO authenticated;
CREATE OR REPLACE FUNCTION private.tn_payout_quantity_view(p_payload jsonb, p_driver text)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 SELECT jsonb_build_object('period',p_payload->'period','drivers',
  coalesce((SELECT jsonb_agg(v ORDER BY v::text) FROM (
   SELECT jsonb_build_object('driver_id',d->'driver_id','name',d->'name','camp',d->'camp','wave',d->'wave','work_days',d->'work_days','delivery',d->'delivery','return',d->'return','freshbag_amount',d->'freshbag_amount','loss',d->'loss') v
   FROM jsonb_array_elements(coalesce(p_payload->'drivers','[]'::jsonb)) d WHERE p_driver IS NULL OR d->>'driver_id'=p_driver
  ) t),'[]'::jsonb),'details',
  coalesce((SELECT jsonb_agg(v ORDER BY v::text) FROM (
   SELECT jsonb_build_object('driver_id',x->'driver_id','date',x->'date','camp',x->'camp','wave',x->'wave','route',x->'route','classify',x->'classify','pay_delivery',coalesce((x->>'pay_delivery')::numeric,0),'pay_return',coalesce((x->>'pay_return')::numeric,0),'split_count',coalesce((x->>'split_count')::integer,1),
    'freshbag_amount',coalesce((x->>'freshbag_amount')::numeric,CASE WHEN x->>'classify'='재사용포장재 회수 인센티브' THEN (x->>'amount')::numeric END,0),
    'loss_metadata',CASE WHEN x->>'is_loss'='true' THEN x->'loss_metadata' END,
    'loss_deduction',CASE WHEN x->>'is_loss'='true' THEN -(x->>'amount')::numeric END) v
   FROM jsonb_array_elements(coalesce(p_payload->'details','[]'::jsonb)) x
   WHERE x->>'driver_id' ~ '^[0-9]+$' AND (p_driver IS NULL OR x->>'driver_id'=p_driver)
     AND (coalesce((x->>'pay_delivery')::numeric,0)<>0 OR coalesce((x->>'pay_return')::numeric,0)<>0 OR x->>'is_loss'='true' OR coalesce((x->>'freshbag_amount')::numeric,CASE WHEN x->>'classify'='재사용포장재 회수 인센티브' THEN (x->>'amount')::numeric END,0)<>0)
  ) t),'[]'::jsonb));
$function$;
REVOKE ALL ON FUNCTION private.tn_payout_quantity_view(p_payload jsonb, p_driver text) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION private.tn_payout_read_internal(p_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ BEGIN
 PERFORM private.tn_payout_require_access();
 IF p_month IS NULL OR extract(day FROM p_month)<>1 THEN RAISE EXCEPTION 'INVALID_MONTH'; END IF;
 RETURN jsonb_build_object(
  'month',to_char(p_month,'YYYY-MM'),
  'raw_rows',(SELECT count(*) FROM public.tonest_account a WHERE a.date_year=extract(year FROM p_month)::integer AND a.date_month=extract(month FROM p_month)::integer),
  'meta',(SELECT to_jsonb(m) FROM public.tn_payout_months m WHERE settlement_month=p_month),
  'run',(SELECT jsonb_build_object('id',r.id,'version',r.version,'created_at',r.created_at,
     'created_by',r.created_by,'input_revision',r.input_revision,'source_fingerprint',r.source_fingerprint,
     'engine_version',r.engine_version,'payload',r.payload)
    FROM public.tn_payout_runs r JOIN public.tn_payout_months m ON m.current_run_id=r.id WHERE m.settlement_month=p_month),
  'quantity_run',(SELECT jsonb_build_object('id',r.id,'version',r.version,'created_at',r.created_at,'payload',r.payload) FROM public.tn_payout_runs r JOIN public.tn_payout_months m ON m.quantity_run_id=r.id WHERE m.settlement_month=p_month),
  'quantity_matches_current',coalesce((SELECT private.tn_payout_quantity_view(q.payload,NULL)=private.tn_payout_quantity_view(r.payload,NULL) FROM public.tn_payout_months m JOIN public.tn_payout_runs q ON q.id=m.quantity_run_id JOIN public.tn_payout_runs r ON r.id=m.current_run_id WHERE m.settlement_month=p_month),false),
  'drivers',private.tn_payout_drivers_internal(p_month),
  'assignments',coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.created_at) FROM public.tn_payout_assignments a WHERE settlement_month=p_month),'[]'::jsonb),
  'fixed_costs',coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM public.tn_payout_fixed_costs c),'[]'::jsonb),
  'history',coalesce((SELECT jsonb_agg(x ORDER BY x.version DESC) FROM
    (SELECT id,version,created_at,engine_version FROM public.tn_payout_runs WHERE settlement_month=p_month ORDER BY version DESC LIMIT 30) x),'[]'::jsonb),
  'audit',coalesce((SELECT jsonb_agg(x ORDER BY x.id DESC) FROM
    (SELECT id,action,actor_id,created_at FROM public.tn_payout_audit_log WHERE settlement_month=p_month ORDER BY id DESC LIMIT 50) x),'[]'::jsonb)
 );
END $function$;
REVOKE ALL ON FUNCTION private.tn_payout_read_internal(p_month date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.tn_payout_read_internal(p_month date) TO authenticated;
CREATE OR REPLACE FUNCTION private.tn_payout_command_internal(p_month date, p_expected_revision integer, p_action text, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE m public.tn_payout_months%rowtype; before_value jsonb; after_value jsonb;
        v_id uuid; v_driver bigint; v_cost bigint; v_count integer; v_run public.tn_payout_runs%rowtype;
        v_source text; v_day date; v_kind text; v_split bigint[]; v_base bigint; v_candidates bigint[]; v_drivers jsonb;
BEGIN
 PERFORM private.tn_payout_require_access();
 IF p_month IS NULL OR extract(day FROM p_month)<>1 THEN RAISE EXCEPTION 'INVALID_MONTH'; END IF;
 IF p_data IS NULL OR jsonb_typeof(p_data)<>'object' THEN RAISE EXCEPTION 'INVALID_PAYLOAD'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('tn_payout:'||p_month::text,0));
 SELECT * INTO m FROM public.tn_payout_months WHERE settlement_month=p_month FOR UPDATE;
 IF NOT FOUND THEN
   IF p_action<>'init' THEN RAISE EXCEPTION 'MONTH_NOT_INITIALIZED'; END IF;
   INSERT INTO public.tn_payout_months(settlement_month,costs,updated_by)
   VALUES(p_month,coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM public.tn_payout_fixed_costs c),'[]'::jsonb),auth.uid());
   INSERT INTO public.tn_payout_audit_log(settlement_month,actor_id,action,after_data)
   VALUES(p_month,auth.uid(),'init','{}'::jsonb);
   RETURN jsonb_build_object('ok',true,'input_revision',0);
 END IF;
 IF p_action='init' THEN RETURN jsonb_build_object('ok',true,'input_revision',m.input_revision); END IF;
 IF p_expected_revision IS NULL OR p_expected_revision<>m.input_revision THEN
   RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='REVISION_CONFLICT';
 END IF;
 IF m.status='confirmed' AND p_action<>'reopen' THEN RAISE EXCEPTION 'MONTH_LOCKED'; END IF;
 IF m.quantity_run_id IS NOT NULL AND p_action IN ('assignment_save','assignment_delete') THEN RAISE EXCEPTION 'QUANTITY_LOCKED'; END IF;
 before_value:=to_jsonb(m)-'settings'-'costs';
 IF p_action='quantity_confirm' THEN
   IF m.quantity_run_id IS NOT NULL THEN RAISE EXCEPTION 'QUANTITY_LOCKED'; END IF;
   LOCK TABLE public.tn_dragon_car,public.tonest_account,public.tonest_info,public.tonest_route_info,public.tn_dragon_car_subtraction,public.numbering_requests IN SHARE MODE;
   SELECT * INTO v_run FROM public.tn_payout_runs WHERE id=m.current_run_id AND settlement_month=p_month;
   IF NOT FOUND OR v_run.input_revision<>m.input_revision OR v_run.id::text IS DISTINCT FROM p_data->>'run_id' THEN RAISE EXCEPTION 'RECALCULATION_REQUIRED'; END IF;
   IF v_run.source_fingerprint<>md5((private.tn_payout_collect_internal(p_month)-'previous_run_id')::text) THEN RAISE EXCEPTION 'SOURCE_CHANGED_RECALCULATE'; END IF;
   IF jsonb_typeof(v_run.payload->'errors') IS DISTINCT FROM 'array' OR EXISTS(SELECT 1 FROM jsonb_array_elements(v_run.payload->'errors') e WHERE coalesce(e->>'code','') NOT IN ('INSURANCE_FLAG_REQUIRED','INSURANCE_RULES_REVIEW_REQUIRED','FIXED_COSTS_REVIEW_REQUIRED','INVALID_FIXED_COST','NEGATIVE_PAYOUT','VAT_FLAG_REQUIRED','MASTER_RATE_REQUIRED','MASTER_RATE_INVALID','NEGATIVE_SETTING','NEGATIVE_UNIT_PRICE','RATE_NOT_FOUND','RATE_ROLE_NOT_FOUND','RATE_PERIOD_CONFLICT','RATE_CONFLICT','EXCEL_REFERENCE_DIFFERENCE','ADJUSTMENT_REASON_REQUIRED')) THEN RAISE EXCEPTION 'QUANTITY_UNRESOLVED_ERRORS'; END IF;
   IF jsonb_array_length(v_run.payload->'drivers')=0 OR EXISTS(SELECT 1 FROM jsonb_array_elements(v_run.payload->'details') e WHERE e->>'driver_id' ~ '^[0-9]+$' AND e->>'is_loss'='true' AND NOT(e?'loss_metadata')) THEN RAISE EXCEPTION 'RECALCULATION_REQUIRED'; END IF;
   UPDATE public.tn_payout_months SET quantity_run_id=v_run.id,quantity_confirmed_at=now(),quantity_confirmed_by=auth.uid(),updated_at=now(),updated_by=auth.uid() WHERE settlement_month=p_month;
   after_value:=jsonb_build_object('quantity_run_id',v_run.id,'version',v_run.version);
 ELSIF p_action='quantity_reopen' THEN
   IF m.quantity_run_id IS NULL OR length(btrim(coalesce(p_data->>'reason','')))<1 THEN RAISE EXCEPTION 'REOPEN_REASON_REQUIRED'; END IF;
   UPDATE public.tn_payout_months SET quantity_run_id=NULL,quantity_confirmed_at=NULL,quantity_confirmed_by=NULL,updated_at=now(),updated_by=auth.uid() WHERE settlement_month=p_month;
   after_value:=jsonb_build_object('reason',p_data->>'reason','quantity_run_id',NULL);
 ELSIF p_action='assignment_save' THEN
   -- Reject outdated condition-based clients rather than silently widening a rule.
   IF NOT (p_data ? 'delivery_date') THEN RAISE EXCEPTION 'ASSIGNMENT_LEGACY_CONDITIONS'; END IF;
   v_id:=coalesce(nullif(p_data->>'id','')::uuid,gen_random_uuid());
   SELECT to_jsonb(a) INTO before_value FROM public.tn_payout_assignments a WHERE a.id=v_id;
   IF before_value IS NOT NULL AND (before_value->>'settlement_month')::date<>p_month THEN RAISE EXCEPTION 'INVALID_RULE_MONTH'; END IF;
   v_source:=regexp_replace(lower(regexp_replace(split_part(coalesce(p_data->>'source_id',''),'/',1),'[[:space:]]','','g')),'@df$','');
   v_day:=nullif(p_data->>'delivery_date','')::date;
   v_kind:=coalesce(p_data->>'target_kind','driver');
   IF v_source='' OR v_kind NOT IN ('driver','company','heroes','split') THEN RAISE EXCEPTION 'INVALID_RULE'; END IF;
   IF v_source='영업점수수료' THEN RAISE EXCEPTION 'FIXED_ACCOUNT_ASSIGNMENT'; END IF;
   IF (v_kind IN ('heroes','split') AND v_day IS NULL) THEN RAISE EXCEPTION 'DELIVERY_DATE_REQUIRED'; END IF;
   IF EXISTS(SELECT 1 FROM public.tn_payout_assignments a WHERE a.settlement_month=p_month AND a.source_id=v_source
       AND a.delivery_date IS NOT DISTINCT FROM v_day AND a.id<>v_id) THEN RAISE EXCEPTION 'ASSIGNMENT_DAY_CONFLICT'; END IF;
   IF v_day IS NOT NULL AND NOT EXISTS(
     SELECT 1 FROM public.tonest_account a WHERE a.date_year=extract(year FROM p_month)::integer AND a.date_month=extract(month FROM p_month)::integer
     AND regexp_replace(lower(regexp_replace(split_part(coalesce(a.id,''),'/',1),'[[:space:]]','','g')),'@df$','')=v_source AND a.delivery_date=v_day
   ) THEN RAISE EXCEPTION 'ASSIGNMENT_SOURCE_NOT_FOUND'; END IF;
   v_split:=ARRAY[]::bigint[];
   IF v_kind='split' THEN
     IF jsonb_typeof(p_data->'split_driver_ids') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'SPLIT_INVALID_PARTICIPANTS'; END IF;
     IF jsonb_array_length(p_data->'split_driver_ids') NOT BETWEEN 1 AND 19 OR EXISTS(
       SELECT 1 FROM jsonb_array_elements_text(p_data->'split_driver_ids') AS x(v) WHERE v IS NULL OR v !~ '^[0-9]{1,18}$'
     ) THEN RAISE EXCEPTION 'SPLIT_INVALID_PARTICIPANTS'; END IF;
     SELECT array_agg(v::bigint ORDER BY v::bigint) INTO v_split FROM jsonb_array_elements_text(p_data->'split_driver_ids') AS x(v);
     IF cardinality(v_split)<>(SELECT count(DISTINCT id) FROM unnest(v_split) AS t(id))
       OR EXISTS(SELECT 1 FROM unnest(v_split) AS t(id) LEFT JOIN public.tonest_info d ON d.pk_id=t.id WHERE d.pk_id IS NULL)
       THEN RAISE EXCEPTION 'SPLIT_INVALID_PARTICIPANTS'; END IF;
     IF true THEN
       SELECT target_driver_id INTO v_base FROM public.tn_payout_assignments WHERE settlement_month=p_month AND source_id=v_source AND delivery_date IS NULL AND id<>v_id;
       IF NOT FOUND THEN
         v_drivers:=private.tn_payout_drivers_internal(p_month);
         SELECT array_agg((a->>'pk_id')::bigint) INTO v_candidates FROM jsonb_array_elements(v_drivers) a
          WHERE regexp_replace(lower(regexp_replace(split_part(coalesce(a->>'coupang_id',''),'/',1),'[[:space:]]','','g')),'@df$','')=v_source;
         IF coalesce(cardinality(v_candidates),0)=0 THEN
           SELECT array_agg((a->>'pk_id')::bigint) INTO v_candidates FROM jsonb_array_elements(v_drivers) a WHERE (a->'alias_ids') ? v_source;
         END IF;
         IF cardinality(v_candidates)=1 THEN v_base:=v_candidates[1]; END IF;
       END IF;
     END IF;
     IF v_base IS NULL OR v_base=ANY(v_split) THEN RAISE EXCEPTION 'SPLIT_INVALID_PARTICIPANTS'; END IF;
   END IF;
   IF v_kind='heroes' AND ((p_data->>'vendor_amount') IS NULL OR (p_data->>'vendor_amount') !~ '^[0-9]{1,14}$') THEN RAISE EXCEPTION 'HEROES_INVALID_AMOUNT'; END IF;
   INSERT INTO public.tn_payout_assignments(id,settlement_month,source_id,target_kind,target_driver_id,delivery_date,split_driver_ids,reason,created_by,updated_by,vendor_company,vendor_bank,vendor_account,vendor_amount)
   VALUES(v_id,p_month,v_source,v_kind,CASE WHEN v_kind='driver' THEN nullif(p_data->>'target_driver_id','')::bigint END,
    v_day,v_split,coalesce(nullif(btrim(p_data->>'reason'),''),CASE WHEN v_kind='split' THEN '공동 정산' WHEN v_kind='heroes' THEN '히어로즈 용차 사용' ELSE '귀속 변경' END),auth.uid(),auth.uid(),
    CASE WHEN v_kind='heroes' THEN nullif(btrim(p_data->>'vendor_company'),'') END,
    CASE WHEN v_kind='heroes' THEN nullif(btrim(p_data->>'vendor_bank'),'') END,
    CASE WHEN v_kind='heroes' THEN nullif(btrim(p_data->>'vendor_account'),'') END,
    CASE WHEN v_kind='heroes' THEN (p_data->>'vendor_amount')::numeric END)
   ON CONFLICT(id) DO UPDATE SET source_id=excluded.source_id,target_kind=excluded.target_kind,target_driver_id=excluded.target_driver_id,
    delivery_date=excluded.delivery_date,split_driver_ids=excluded.split_driver_ids,reason=excluded.reason,updated_at=now(),updated_by=auth.uid(),
    vendor_company=excluded.vendor_company,vendor_bank=excluded.vendor_bank,vendor_account=excluded.vendor_account,vendor_amount=excluded.vendor_amount;
   SELECT to_jsonb(a) INTO after_value FROM public.tn_payout_assignments a WHERE a.id=v_id;
 ELSIF p_action='assignment_delete' THEN
   DELETE FROM public.tn_payout_assignments a WHERE a.id=(p_data->>'id')::uuid AND a.settlement_month=p_month RETURNING to_jsonb(a) INTO before_value;
   IF NOT FOUND THEN RAISE EXCEPTION 'RULE_NOT_FOUND'; END IF;
 ELSIF p_action='month_settings' THEN
   IF jsonb_typeof(p_data->'settings') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_SETTINGS'; END IF;
   before_value:=m.settings; after_value:=jsonb_strip_nulls(m.settings||(p_data->'settings'));
   UPDATE public.tn_payout_months SET settings=after_value WHERE settlement_month=p_month;
 ELSIF p_action='cost_master_save' THEN
   v_cost:=nullif(p_data->>'id','')::bigint;
   IF v_cost IS NULL THEN
     INSERT INTO public.tn_payout_fixed_costs(description,amount)
     VALUES(btrim(p_data->>'description'),(p_data->>'amount')::numeric) RETURNING id INTO v_cost;
   ELSE
     SELECT to_jsonb(c) INTO before_value FROM public.tn_payout_fixed_costs c WHERE id=v_cost;
     UPDATE public.tn_payout_fixed_costs SET description=btrim(p_data->>'description'),amount=(p_data->>'amount')::numeric WHERE id=v_cost;
     IF NOT FOUND THEN RAISE EXCEPTION 'COST_NOT_FOUND'; END IF;
   END IF;
   SELECT to_jsonb(c) INTO after_value FROM public.tn_payout_fixed_costs c WHERE id=v_cost;
 ELSIF p_action='cost_master_delete' THEN
   DELETE FROM public.tn_payout_fixed_costs c WHERE id=(p_data->>'id')::bigint RETURNING to_jsonb(c) INTO before_value;
   IF NOT FOUND THEN RAISE EXCEPTION 'COST_NOT_FOUND'; END IF;
 ELSIF p_action='costs_apply' THEN
   before_value:=m.costs;
   SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY id),'[]'::jsonb) INTO after_value FROM public.tn_payout_fixed_costs c;
   UPDATE public.tn_payout_months SET costs=after_value WHERE settlement_month=p_month;
 ELSIF p_action='costs_save' THEN
   IF jsonb_typeof(p_data->'costs') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_COSTS'; END IF;
   IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_data->'costs') x WHERE
      nullif(btrim(x->>'description'),'') IS NULL OR (x->>'amount') IS NULL OR (x->>'amount')::numeric<0) THEN RAISE EXCEPTION 'INVALID_COSTS'; END IF;
   before_value:=m.costs; after_value:=p_data->'costs';
   UPDATE public.tn_payout_months SET costs=after_value WHERE settlement_month=p_month;
 ELSIF p_action='confirm' THEN
   IF m.quantity_run_id IS NULL THEN RAISE EXCEPTION 'QUANTITY_CONFIRM_REQUIRED'; END IF;
   IF private.tn_payout_quantity_view((SELECT payload FROM public.tn_payout_runs WHERE id=m.quantity_run_id),NULL) IS DISTINCT FROM private.tn_payout_quantity_view((SELECT payload FROM public.tn_payout_runs WHERE id=m.current_run_id),NULL) THEN RAISE EXCEPTION 'QUANTITY_CHANGED_REOPEN'; END IF;
   LOCK TABLE public.tn_dragon_car,public.tonest_account,public.tonest_info,
     public.tonest_route_info,public.tn_dragon_car_subtraction,
     public.numbering_requests IN SHARE MODE;
   SELECT * INTO v_run FROM public.tn_payout_runs WHERE id=m.current_run_id;
   IF NOT FOUND OR v_run.input_revision<>m.input_revision THEN RAISE EXCEPTION 'RECALCULATION_REQUIRED'; END IF;
   IF jsonb_typeof(v_run.payload->'errors') IS DISTINCT FROM 'array' OR jsonb_array_length(v_run.payload->'errors')>0 THEN RAISE EXCEPTION 'UNRESOLVED_ERRORS'; END IF;
   IF v_run.source_fingerprint<>md5((private.tn_payout_collect_internal(p_month)-'previous_run_id')::text) THEN
      RAISE EXCEPTION 'SOURCE_CHANGED_RECALCULATE';
   END IF;
   UPDATE public.tn_payout_months SET status='confirmed',confirmed_at=now(),confirmed_by=auth.uid(),updated_at=now(),updated_by=auth.uid() WHERE settlement_month=p_month;
   after_value:=jsonb_build_object('run_id',m.current_run_id,'status','confirmed');
 ELSIF p_action='reopen' THEN
   IF m.status<>'confirmed' OR length(btrim(coalesce(p_data->>'reason','')))<1 THEN RAISE EXCEPTION 'REOPEN_REASON_REQUIRED'; END IF;
   UPDATE public.tn_payout_months SET status='draft',confirmed_at=NULL,confirmed_by=NULL WHERE settlement_month=p_month;
   after_value:=jsonb_build_object('reason',p_data->>'reason','status','draft');
 ELSE RAISE EXCEPTION 'UNKNOWN_ACTION';
 END IF;
 IF p_action NOT IN ('confirm','quantity_confirm','quantity_reopen') THEN
   UPDATE public.tn_payout_months SET input_revision=input_revision+1,updated_at=now(),updated_by=auth.uid() WHERE settlement_month=p_month;
 END IF;
 INSERT INTO public.tn_payout_audit_log(settlement_month,actor_id,action,before_data,after_data)
 VALUES(p_month,auth.uid(),p_action,before_value,after_value);
 RETURN jsonb_build_object('ok',true,'input_revision',(SELECT input_revision FROM public.tn_payout_months WHERE settlement_month=p_month));
END $function$;
REVOKE ALL ON FUNCTION private.tn_payout_command_internal(p_month date, p_expected_revision integer, p_action text, p_data jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.tn_payout_command_internal(p_month date, p_expected_revision integer, p_action text, p_data jsonb) TO authenticated;
CREATE OR REPLACE FUNCTION private.tn_payout_commit_internal(p_month date, p_expected_revision integer, p_expected_run_id uuid, p_actor uuid, p_session_id uuid, p_source_fingerprint text, p_engine_version text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$ DECLARE m public.tn_payout_months%rowtype; d jsonb; v_id uuid; v_version integer; BEGIN
 IF NOT private.tn_payout_allowed_user(p_actor) OR NOT EXISTS(SELECT 1 FROM auth.sessions WHERE user_id=p_actor AND id=p_session_id) THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='PAYOUT_ACCESS_DENIED';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('tn_payout:'||p_month::text,0));
 SELECT * INTO m FROM public.tn_payout_months WHERE settlement_month=p_month FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'MONTH_NOT_INITIALIZED'; END IF;
 IF m.status<>'draft' THEN RAISE EXCEPTION 'MONTH_LOCKED'; END IF;
 IF p_expected_revision IS DISTINCT FROM m.input_revision OR p_expected_run_id IS DISTINCT FROM m.current_run_id THEN
   RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='REVISION_CONFLICT';
 END IF;
   LOCK TABLE public.tn_dragon_car,public.tonest_account,public.tonest_info,
     public.tonest_route_info,public.tn_dragon_car_subtraction,
     public.numbering_requests IN SHARE MODE;
 IF coalesce(p_engine_version,'') NOT IN ('tn-payout-2.6.0','tn-payout-2.7.0','tn-payout-2.8.0') AND EXISTS(SELECT 1 FROM public.tn_payout_assignments WHERE settlement_month=p_month AND delivery_date IS NOT NULL) THEN
   RAISE EXCEPTION 'RECALCULATION_REQUIRED';
 END IF;
 d:=private.tn_payout_collect_internal(p_month);
 IF coalesce(p_engine_version,'')<>'tn-payout-2.8.0' AND (
   EXISTS(SELECT 1 FROM jsonb_array_elements(d->'dragon_reference') r WHERE r->>'split_mode' IN ('half','allocated'))

 ) THEN RAISE EXCEPTION 'RECALCULATION_REQUIRED'; END IF;
 IF md5((d-'previous_run_id')::text) IS DISTINCT FROM p_source_fingerprint THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='SOURCE_CHANGED_RECALCULATE'; END IF;
 IF (p_engine_version IS NULL OR p_engine_version NOT IN ('tn-payout-2.0.0','tn-payout-2.2.0','tn-payout-2.3.0','tn-payout-2.4.0','tn-payout-2.5.0','tn-payout-2.6.0','tn-payout-2.7.0','tn-payout-2.8.0')) OR p_payload->>'month' IS DISTINCT FROM to_char(p_month,'YYYY-MM')
    OR p_payload->>'engine_version' IS DISTINCT FROM p_engine_version
    OR p_payload->'previous_run_id' IS DISTINCT FROM coalesce(to_jsonb(p_expected_run_id),'null'::jsonb)
    OR jsonb_typeof(p_payload->'drivers') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_payload->'errors') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_SNAPSHOT'; END IF;
 SELECT coalesce(max(version),0)+1 INTO v_version FROM public.tn_payout_runs WHERE settlement_month=p_month;
 INSERT INTO public.tn_payout_runs(settlement_month,version,input_revision,source_fingerprint,engine_version,payload,created_by)
 VALUES(p_month,v_version,m.input_revision,p_source_fingerprint,p_engine_version,p_payload,p_actor) RETURNING id INTO v_id;
 UPDATE public.tn_payout_months SET current_run_id=v_id,updated_at=now(),updated_by=p_actor WHERE settlement_month=p_month;
 INSERT INTO public.tn_payout_audit_log(settlement_month,actor_id,action,after_data)
 VALUES(p_month,p_actor,'calculate_save',jsonb_build_object('run_id',v_id,'version',v_version,'source_fingerprint',p_source_fingerprint));
 RETURN jsonb_build_object('ok',true,'run_id',v_id,'version',v_version);
END $function$;
REVOKE ALL ON FUNCTION private.tn_payout_commit_internal(p_month date, p_expected_revision integer, p_expected_run_id uuid, p_actor uuid, p_session_id uuid, p_source_fingerprint text, p_engine_version text, p_payload jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.tn_payout_commit_internal(p_month date, p_expected_revision integer, p_expected_run_id uuid, p_actor uuid, p_session_id uuid, p_source_fingerprint text, p_engine_version text, p_payload jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.tn_payout_access()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ SELECT private.tn_payout_access_internal(); $function$;
REVOKE ALL ON FUNCTION public.tn_payout_access() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.tn_payout_access() TO authenticated;
CREATE OR REPLACE FUNCTION public.tn_payout_can_access()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ SELECT private.tn_payout_can_access_internal(); $function$;
REVOKE ALL ON FUNCTION public.tn_payout_can_access() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.tn_payout_can_access() TO authenticated;
CREATE OR REPLACE FUNCTION public.tn_payout_command(p_month date, p_expected_revision integer, p_action text, p_data jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ SELECT private.tn_payout_command_internal(p_month,p_expected_revision,p_action,p_data); $function$;
REVOKE ALL ON FUNCTION public.tn_payout_command(p_month date, p_expected_revision integer, p_action text, p_data jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.tn_payout_command(p_month date, p_expected_revision integer, p_action text, p_data jsonb) TO authenticated;
CREATE OR REPLACE FUNCTION public.tn_payout_commit(p_month date, p_expected_revision integer, p_expected_run_id uuid, p_actor uuid, p_session_id uuid, p_source_fingerprint text, p_engine_version text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ SELECT private.tn_payout_commit_internal(p_month,p_expected_revision,p_expected_run_id,p_actor,p_session_id,p_source_fingerprint,p_engine_version,p_payload); $function$;
REVOKE ALL ON FUNCTION public.tn_payout_commit(p_month date, p_expected_revision integer, p_expected_run_id uuid, p_actor uuid, p_session_id uuid, p_source_fingerprint text, p_engine_version text, p_payload jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.tn_payout_commit(p_month date, p_expected_revision integer, p_expected_run_id uuid, p_actor uuid, p_session_id uuid, p_source_fingerprint text, p_engine_version text, p_payload jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.tn_payout_inputs(p_month date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ SELECT private.tn_payout_inputs_internal(p_month); $function$;
REVOKE ALL ON FUNCTION public.tn_payout_inputs(p_month date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.tn_payout_inputs(p_month date) TO authenticated;
CREATE OR REPLACE FUNCTION public.tn_payout_read(p_month date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ SELECT private.tn_payout_read_internal(p_month); $function$;
REVOKE ALL ON FUNCTION public.tn_payout_read(p_month date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.tn_payout_read(p_month date) TO authenticated;
CREATE OR REPLACE FUNCTION private.tn_account_upload_revision_internal(p_year integer, p_month integer, p_records jsonb, p_expected_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE old_rows jsonb; old_token text; new_rows jsonb; inserted_count integer; month_state text;
BEGIN
 IF auth.uid() IS NULL OR NOT coalesce(public.tonest_is_super_admin(),false) THEN RAISE EXCEPTION 'admin_required' USING ERRCODE='42501'; END IF;
 IF p_year NOT BETWEEN 2000 AND 2100 OR p_month NOT BETWEEN 1 AND 12 OR p_year IS NULL OR p_month IS NULL THEN RAISE EXCEPTION 'invalid_month'; END IF;
 IF p_records IS NOT NULL THEN
  -- Match payout command lock order; serialize with any legacy source writes.
  LOCK TABLE public.tn_payout_months IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.tonest_account IN SHARE ROW EXCLUSIVE MODE;
 END IF;
 SELECT status INTO month_state FROM public.tn_payout_months WHERE settlement_month=make_date(p_year,p_month,1);
 SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.row_id),'[]'::jsonb) INTO old_rows
 FROM (SELECT a.row_id,a.classify,a.id,a.route,a.delivery_date,a.camp,a.wave,a.parcel,a."return",a.price,a.freshbag_incentive,a.default_price,a.freshbag_incentive_price,a.total_price,a.freshbag_return,a.date_year,a.date_month,a.source_sheet,a.company_name,a.driver_name,a.loss_damage_type,a.loss_damage_detail,a.loss_damage_count,a.deduction_price,a.tracking_number,a.product_name FROM public.tonest_account a WHERE a.date_year=p_year AND a.date_month=p_month) r;
 old_token:=md5(old_rows::text);
 IF p_records IS NULL THEN RETURN jsonb_build_object('rows',old_rows,'token',old_token,'confirmed',coalesce(month_state='confirmed',false)); END IF;
 IF month_state='confirmed' THEN RAISE EXCEPTION 'MONTH_LOCKED'; END IF;
 IF p_expected_token IS DISTINCT FROM old_token THEN RAISE EXCEPTION 'SOURCE_CHANGED' USING ERRCODE='40001'; END IF;
 IF jsonb_typeof(p_records) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_records'; END IF;
 IF jsonb_array_length(p_records) NOT BETWEEN 1 AND 20000 OR octet_length(p_records::text)>7500000 THEN RAISE EXCEPTION 'invalid_record_count'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_records) x(date_year integer,date_month integer,source_sheet text) WHERE x.date_year IS DISTINCT FROM p_year OR x.date_month IS DISTINCT FROM p_month OR x.source_sheet IS NULL OR x.source_sheet NOT IN ('정산원천데이터','분실및파손')) THEN RAISE EXCEPTION 'invalid_record_scope'; END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_to_recordset(p_records) x(source_sheet text) WHERE x.source_sheet='정산원천데이터') THEN RAISE EXCEPTION 'missing_source_rows'; END IF;
 -- Type values using the table's own columns and numeric scales before comparing.
 SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) INTO new_rows FROM (SELECT a.classify,a.id,a.route,a.delivery_date,a.camp,a.wave,a.parcel,a."return",a.price,a.freshbag_incentive,a.default_price,a.freshbag_incentive_price,a.total_price,a.freshbag_return,a.date_year,a.date_month,a.source_sheet,a.company_name,a.driver_name,a.loss_damage_type,a.loss_damage_detail,a.loss_damage_count,a.deduction_price,a.tracking_number,a.product_name FROM jsonb_populate_recordset(NULL::public.tonest_account,p_records) a) r;
 IF NOT EXISTS(SELECT v-'row_id' FROM jsonb_array_elements(old_rows) t(v) EXCEPT ALL SELECT v FROM jsonb_array_elements(new_rows) t(v))
 AND NOT EXISTS(SELECT v FROM jsonb_array_elements(new_rows) t(v) EXCEPT ALL SELECT v-'row_id' FROM jsonb_array_elements(old_rows) t(v)) THEN
  RETURN jsonb_build_object('changed',false,'rows',jsonb_array_length(new_rows),'previous_rows',jsonb_array_length(old_rows));
 END IF;
 -- Keep matching rows and their identifiers. Remove/insert only the multiset differences.
 WITH old_rank AS (SELECT (v->>'row_id')::bigint row_id,v-'row_id' payload,row_number() OVER(PARTITION BY v-'row_id' ORDER BY (v->>'row_id')::bigint) rn FROM jsonb_array_elements(old_rows) t(v)),
 new_rank AS (SELECT v payload,row_number() OVER(PARTITION BY v) rn FROM jsonb_array_elements(new_rows) t(v))
 DELETE FROM public.tonest_account a USING old_rank o WHERE a.row_id=o.row_id AND NOT EXISTS(SELECT 1 FROM new_rank n WHERE n.payload=o.payload AND n.rn=o.rn);
 WITH old_rank AS (SELECT v-'row_id' payload,row_number() OVER(PARTITION BY v-'row_id') rn FROM jsonb_array_elements(old_rows) t(v)),
 new_rank AS (SELECT v payload,row_number() OVER(PARTITION BY v) rn FROM jsonb_array_elements(new_rows) t(v)),
 delta AS (SELECT n.payload FROM new_rank n WHERE NOT EXISTS(SELECT 1 FROM old_rank o WHERE o.payload=n.payload AND o.rn=n.rn))
 INSERT INTO public.tonest_account(classify,id,route,delivery_date,camp,wave,parcel,"return",price,freshbag_incentive,default_price,freshbag_incentive_price,total_price,freshbag_return,date_year,date_month,source_sheet,company_name,driver_name,loss_damage_type,loss_damage_detail,loss_damage_count,deduction_price,tracking_number,product_name,created_by,updated_by)
 SELECT a.classify,a.id,a.route,a.delivery_date,a.camp,a.wave,a.parcel,a."return",a.price,a.freshbag_incentive,a.default_price,a.freshbag_incentive_price,a.total_price,a.freshbag_return,a.date_year,a.date_month,a.source_sheet,a.company_name,a.driver_name,a.loss_damage_type,a.loss_damage_detail,a.loss_damage_count,a.deduction_price,a.tracking_number,a.product_name,auth.uid(),auth.uid() FROM delta d CROSS JOIN LATERAL jsonb_populate_record(NULL::public.tonest_account,d.payload) a;
 GET DIAGNOSTICS inserted_count=ROW_COUNT;
 RETURN jsonb_build_object('changed',true,'rows',jsonb_array_length(new_rows),'previous_rows',jsonb_array_length(old_rows),'inserted_rows',inserted_count);
END $function$;
