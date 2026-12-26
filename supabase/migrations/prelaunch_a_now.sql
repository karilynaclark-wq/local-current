-- ── Pre-launch fixes, part A ────────────────────────────────────────────────
-- Safe with the 1.1.0 app that is already in the App Store. Part B
-- (prelaunch_b_after_update.sql) hides columns and waits for the next version.

-- 1) Signed-out visitors can't read or call anything. The app and the admin page
--    always sign in first.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon;
DO $$ DECLARE f RECORD; BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, has_function_privilege('authenticated', p.oid, 'execute') AS app
             FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    IF f.app THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig); END IF;
  END LOOP;
END $$;
-- Only the server uses these two.
REVOKE EXECUTE ON FUNCTION eligible_creator_ids(UUID) FROM authenticated;
REVOKE EXECUTE ON FUNCTION eligible_creator_views(UUID) FROM authenticated;

-- 2) Guards. These were SECURITY DEFINER, so current_user was always the owner and
--    they never blocked anyone. They must run as the caller. Each one lists what
--    the app may change; everything else is refused.
CREATE OR REPLACE FUNCTION _follower_range(n INT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN n < 1000 THEN 'Under 1K' WHEN n < 5000 THEN '1K–5K' WHEN n < 10000 THEN '5K–10K'
              WHEN n < 50000 THEN '10K–50K' WHEN n < 100000 THEN '50K–100K' ELSE '100K+' END;
$$;

CREATE OR REPLACE FUNCTION guard_creator_fields() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE tt social_connections%ROWTYPE; ig social_connections%ROWTYPE;
        ok TEXT[] := ARRAY['zip_code', 'city', 'bio', 'niche'];
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR is_admin() THEN RETURN NEW; END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT * INTO tt FROM social_connections WHERE profile_id = NEW.profile_id AND connection_type = 'oauth' AND platform = 'tiktok';
    SELECT * INTO ig FROM social_connections WHERE profile_id = NEW.profile_id AND connection_type = 'oauth' AND platform = 'instagram';
    IF tt.id IS NULL AND ig.id IS NULL THEN
      RAISE EXCEPTION 'Connect your TikTok or Instagram to continue';
    END IF;
    -- Handles and follower tiers come from the connected accounts, not the request.
    NEW.tiktok_verified := tt.id IS NOT NULL;
    NEW.instagram_verified := ig.id IS NOT NULL;
    NEW.tiktok_handle := ltrim(tt.username, '@');
    NEW.instagram_handle := ltrim(ig.username, '@');
    IF ig.id IS NULL OR (tt.id IS NOT NULL AND coalesce(tt.follower_count, 0) >= coalesce(ig.follower_count, 0)) THEN
      NEW.main_platform := 'tiktok';
      NEW.follower_range := _follower_range(coalesce(tt.follower_count, 0));
      NEW.secondary_platform := CASE WHEN ig.id IS NOT NULL THEN 'instagram' END;
      NEW.secondary_follower_range := CASE WHEN ig.id IS NOT NULL THEN _follower_range(coalesce(ig.follower_count, 0)) END;
    ELSE
      NEW.main_platform := 'instagram';
      NEW.follower_range := _follower_range(coalesce(ig.follower_count, 0));
      NEW.secondary_platform := CASE WHEN tt.id IS NOT NULL THEN 'tiktok' END;
      NEW.secondary_follower_range := CASE WHEN tt.id IS NOT NULL THEN _follower_range(coalesce(tt.follower_count, 0)) END;
    END IF;
    NEW.no_show_count := 0; NEW.late_post_count := 0; NEW.missed_post_count := 0;
    NEW.ai_summary := NULL; NEW.ai_summary_at := NULL; NEW.hidden := false;
    RETURN NEW;
  END IF;

  IF (to_jsonb(NEW) - ok) IS DISTINCT FROM (to_jsonb(OLD) - ok) THEN
    RAISE EXCEPTION 'These details come from your connected accounts';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION guard_business_fields() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE ok TEXT[] := ARRAY['business_name', 'description', 'address', 'city', 'latitude', 'longitude',
                           'website', 'instagram_handle', 'tiktok_handle'];
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR is_admin() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.subscription_tier := 'starter';
    NEW.stripe_customer_id := NULL; NEW.card_brand := NULL; NEW.card_last4 := NULL;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ok) IS DISTINCT FROM (to_jsonb(OLD) - ok) THEN
    RAISE EXCEPTION 'These details can''t be changed here';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_business_fields ON businesses;
CREATE TRIGGER guard_business_fields BEFORE INSERT OR UPDATE ON businesses
  FOR EACH ROW EXECUTE FUNCTION guard_business_fields();

CREATE OR REPLACE FUNCTION guard_redemption_ratings() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE ok TEXT[] := ARRAY['status', 'checked_in_at', 'redeemed_at', 'booked_note',
                           'problem_report_type', 'problem_report_details', 'problem_reported_at'];
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;
  IF (to_jsonb(NEW) - ok) IS DISTINCT FROM (to_jsonb(OLD) - ok) THEN
    RAISE EXCEPTION 'Not allowed to change claim details';
  END IF;
  RETURN NEW;
END $$;

-- 3) Who can write what. Nobody deletes their creator, business or claim rows from
--    the app (Delete account runs on the server), so a bad review can't be erased.
DROP POLICY IF EXISTS "Creators can read/write own record" ON creators;
CREATE POLICY "Creators can add own record" ON creators FOR INSERT TO authenticated WITH CHECK (auth.uid() = profile_id);
CREATE POLICY "Creators can edit own record" ON creators FOR UPDATE TO authenticated USING (auth.uid() = profile_id) WITH CHECK (auth.uid() = profile_id);
DROP POLICY IF EXISTS "Anyone can read approved creators" ON creators;

DROP POLICY IF EXISTS "Businesses can read/write own record" ON businesses;
CREATE POLICY "Businesses can add own record" ON businesses FOR INSERT TO authenticated WITH CHECK (auth.uid() = profile_id);
CREATE POLICY "Businesses can edit own record" ON businesses FOR UPDATE TO authenticated USING (auth.uid() = profile_id) WITH CHECK (auth.uid() = profile_id);

DROP POLICY IF EXISTS "Creators can manage own redemptions" ON redemptions;
CREATE POLICY "Creators can read own redemptions" ON redemptions FOR SELECT TO authenticated
  USING (creator_id IN (SELECT id FROM creators WHERE profile_id = auth.uid()));
CREATE POLICY "Creators can update own redemptions" ON redemptions FOR UPDATE TO authenticated
  USING (creator_id IN (SELECT id FROM creators WHERE profile_id = auth.uid()))
  WITH CHECK (creator_id IN (SELECT id FROM creators WHERE profile_id = auth.uid()));
-- Businesses rate through rate_creator() and never edit claims directly.
DROP POLICY IF EXISTS "Business can rate their redemptions" ON redemptions;

-- Old table, not used by the app any more.
DROP POLICY IF EXISTS "Anyone authenticated can read feedback" ON redemption_feedback;
DROP POLICY IF EXISTS "Creators can insert feedback" ON redemption_feedback;

-- 4) Private fields for the person they belong to (and admins). The next app
--    version uses these, so part B can hide the columns from everyone else.
CREATE OR REPLACE FUNCTION creator_private_info()
RETURNS TABLE (id UUID, zip_code TEXT, no_show_count INT, late_post_count INT, missed_post_count INT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c.zip_code, c.no_show_count, c.late_post_count, c.missed_post_count
    FROM creators c WHERE c.profile_id = auth.uid() OR is_admin();
$$;

-- The reviews the caller wrote for one event (theirs only, so anonymous stays anonymous).
CREATE OR REPLACE FUNCTION my_reviews(p_circuit_id UUID)
RETURNS TABLE (redemption_id UUID, rating INT, note TEXT, anonymous BOOLEAN, problem_reported_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT r.id, r.creator_rating, r.creator_review, r.creator_review_anonymous, r.problem_reported_at
    FROM redemptions r JOIN creators c ON c.id = r.creator_id
   WHERE r.circuit_id = p_circuit_id AND c.profile_id = auth.uid()
  UNION ALL
  SELECT r.id, r.business_rating, r.business_public_review, r.business_review_anonymous, NULL
    FROM redemptions r JOIN circuits ci ON ci.id = r.circuit_id JOIN businesses b ON b.id = ci.business_id
   WHERE r.circuit_id = p_circuit_id AND b.profile_id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION admin_claim_reports()
RETURNS TABLE (id UUID, creator_id UUID, problem_report_type TEXT, problem_report_details TEXT,
               problem_reported_at TIMESTAMPTZ, circuit_title TEXT, business_name TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT r.id, r.creator_id, r.problem_report_type, r.problem_report_details, r.problem_reported_at, ci.title, b.business_name
    FROM redemptions r LEFT JOIN circuits ci ON ci.id = r.circuit_id LEFT JOIN businesses b ON b.id = ci.business_id
   WHERE is_admin() AND r.problem_report_type IS NOT NULL
   ORDER BY r.problem_reported_at DESC;
$$;

-- 5) Released tickets. With one code per creator, the old code may already be used,
--    so the spot closes until the business adds a new one.
CREATE OR REPLACE FUNCTION withdraw_request(p_redemption_id UUID) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_circuit circuits%ROWTYPE;
  v_id      UUID;
  v_status  TEXT;
  v_filled  INT;
BEGIN
  SELECT r.circuit_id INTO v_id
    FROM redemptions r JOIN creators c ON c.id = r.creator_id
   WHERE r.id = p_redemption_id AND c.profile_id = auth.uid();
  IF v_id IS NULL THEN RAISE EXCEPTION 'Request not found'; END IF;
  SELECT * INTO v_circuit FROM circuits WHERE id = v_id FOR UPDATE;
  SELECT status INTO v_status FROM redemptions WHERE id = p_redemption_id FOR UPDATE;
  IF v_status NOT IN ('requested', 'approved', 'claimed') THEN
    RAISE EXCEPTION 'This request can no longer be withdrawn';
  END IF;

  UPDATE redemptions SET status = 'cancelled' WHERE id = p_redemption_id;
  IF v_status = 'requested' THEN RETURN; END IF;

  SELECT count(*) INTO v_filled FROM redemptions
   WHERE circuit_id = v_id AND status IN ('approved', 'checked_in', 'completed', 'claimed');

  IF v_circuit.code_mode = 'list' THEN
    UPDATE circuits SET max_redemptions = greatest(max_redemptions - 1, 0),
           is_active = is_active AND v_filled < greatest(max_redemptions - 1, 0)
     WHERE id = v_id AND max_redemptions IS NOT NULL;
  ELSIF v_circuit.max_redemptions IS NOT NULL AND v_filled = v_circuit.max_redemptions - 1
        AND (v_circuit.expires_at IS NULL OR v_circuit.expires_at > now())
        AND (v_circuit.event_at IS NULL OR v_circuit.event_at > now()) THEN
    UPDATE circuits SET is_active = true WHERE id = v_id;
  END IF;
END $$;

-- The business adds codes to a one-code-per-creator event: one new spot per code,
-- and the event reopens. Returns how many were added.
CREATE OR REPLACE FUNCTION add_ticket_codes(p_circuit_id UUID, p_codes TEXT[]) RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_circuit circuits%ROWTYPE; v_new TEXT[]; v_n INT;
BEGIN
  SELECT ci.* INTO v_circuit FROM circuits ci JOIN businesses b ON b.id = ci.business_id
   WHERE ci.id = p_circuit_id AND b.profile_id = auth.uid() FOR UPDATE OF ci;
  IF v_circuit.id IS NULL THEN RAISE EXCEPTION 'Event not found'; END IF;
  IF v_circuit.code_mode IS DISTINCT FROM 'list' THEN RAISE EXCEPTION 'This event uses one code for everyone'; END IF;
  IF v_circuit.event_at IS NOT NULL AND v_circuit.event_at < now() THEN RAISE EXCEPTION 'This event has already happened'; END IF;

  SELECT array_agg(DISTINCT btrim(c)) INTO v_new FROM unnest(p_codes) c
   WHERE btrim(c) <> '' AND NOT EXISTS (SELECT 1 FROM circuit_codes x WHERE x.circuit_id = p_circuit_id AND x.code = btrim(c));
  v_n := coalesce(array_length(v_new, 1), 0);
  IF v_n = 0 THEN RAISE EXCEPTION 'Those codes were already added. Add new ones'; END IF;
  IF v_n > 500 THEN RAISE EXCEPTION 'Add up to 500 codes at a time'; END IF;

  INSERT INTO circuit_codes (circuit_id, code) SELECT p_circuit_id, unnest(v_new);
  UPDATE circuits SET max_redemptions = max_redemptions + v_n, is_active = true WHERE id = p_circuit_id;
  RETURN v_n;
END $$;

-- 6) Deleting an event tells everyone who has tickets or asked for them. Runs for
--    deleted accounts too. The rows are about to go, so the details are sent along.
CREATE OR REPLACE FUNCTION notify_event_cancelled() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT rd.id, c.profile_id, rd.status,
           coalesce(rd.event_at, (rd.going_on + time '21:00') AT TIME ZONE 'America/Chicago', OLD.event_at) AS starts
      FROM redemptions rd JOIN creators c ON c.id = rd.creator_id
     WHERE rd.circuit_id = OLD.id AND rd.status IN ('requested', 'approved', 'claimed', 'checked_in')
  LOOP
    CONTINUE WHEN r.starts IS NOT NULL AND r.starts < now();
    BEGIN
      PERFORM net.http_post(
        url := 'https://pxncnpuzgdmlsaxgrxkq.supabase.co/functions/v1/send-email',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'x-cron-secret', (SELECT value FROM private_settings WHERE key = 'cron_secret')),
        body := jsonb_build_object('type', 'cancelled', 'id', r.id, 'profile_id', r.profile_id,
          'title', OLD.title, 'business', _business_name(OLD.business_id), 'starts', r.starts,
          'has_tickets', r.status <> 'requested'));
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'cancel notice failed: %', SQLERRM;  -- never block the delete
    END;
  END LOOP;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS notify_event_cancelled ON circuits;
CREATE TRIGGER notify_event_cancelled BEFORE DELETE ON circuits FOR EACH ROW EXECUTE FUNCTION notify_event_cancelled();

-- 7) New functions: signed-in people only.
DO $$ DECLARE f TEXT; BEGIN
  FOREACH f IN ARRAY ARRAY['creator_private_info()', 'my_reviews(uuid)', 'admin_claim_reports()',
                           'add_ticket_codes(uuid,text[])', 'withdraw_request(uuid)', '_follower_range(int)'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION notify_event_cancelled() FROM PUBLIC, anon, authenticated;

-- 8) Profile photos: images only, 5 MB at most.
UPDATE storage.buckets SET file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/jpeg', 'image/jpg', 'image/png', 'image/heic', 'image/heif', 'image/webp', 'image/gif']
 WHERE id = 'avatars';

-- 9) Nightly cleanup: messages after 12 months (as the privacy policy says) and
--    half-finished TikTok/Instagram connections after a day.
SELECT cron.schedule('privacy-cleanup', '30 9 * * *', $cron$
  DELETE FROM public.messages WHERE created_at < now() - interval '12 months';
  DELETE FROM public.oauth_states WHERE created_at < now() - interval '1 day';
$cron$);

NOTIFY pgrst, 'reload schema';
