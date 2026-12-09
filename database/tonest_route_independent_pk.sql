-- Run only after independent-PK worker and frontend are deployed.
BEGIN;
SELECT pg_advisory_xact_lock(62174118);
LOCK TABLE public.tonest_route_info, public.tonest_route_subroutes IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.tn_payout_runs) OR EXISTS(SELECT 1 FROM public.tn_payout_months) THEN RAISE EXCEPTION 'Payout records exist; review before migration'; END IF;
 IF EXISTS(SELECT 1 FROM public.tonest_route_info WHERE id>0 AND maroowell_subsubroute_id IS NULL) THEN RAISE EXCEPTION 'Unmapped legacy positive ID'; END IF;
END $$;
CREATE TEMP TABLE route_pk_map ON COMMIT DROP AS SELECT id old_id, (SELECT coalesce(max(id),0) FROM public.tonest_route_info WHERE id>0)+row_number() OVER(ORDER BY camp,route_code,wave,id) new_id FROM public.tonest_route_info WHERE id<0;
ALTER TABLE public.tonest_route_subroutes DROP CONSTRAINT tonest_route_subroutes_route_info_id_fkey;
ALTER TABLE public.tonest_route_subroutes ADD CONSTRAINT tonest_route_subroutes_route_info_id_fkey FOREIGN KEY(route_info_id) REFERENCES public.tonest_route_info(id) ON UPDATE CASCADE ON DELETE CASCADE;
UPDATE public.tonest_route_info r SET id=m.new_id FROM route_pk_map m WHERE r.id=m.old_id;
ALTER SEQUENCE public.tonest_route_info_local_id_seq INCREMENT BY 1 MINVALUE 1 NO MAXVALUE START WITH 1 RESTART WITH 1;
SELECT setval('public.tonest_route_info_local_id_seq', (SELECT max(id) FROM public.tonest_route_info),true);
ALTER TABLE public.tonest_route_info ADD CONSTRAINT tonest_route_info_positive_id CHECK(id>0);
COMMENT ON COLUMN public.tonest_route_info.id IS 'Independent TO:NEST positive bigint PK; external MAROOWELL ID is separate';
COMMIT;