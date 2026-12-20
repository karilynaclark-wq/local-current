-- Event setup v2: multiple dates, creator costs, median-views minimum, "both" platforms,
-- and criteria for "I'll pick them" (manual) events.
--
-- Dates: circuits.event_dates holds up to 10 date/times. circuits.event_at stays set to the
-- LAST date so existing "event is over" logic keeps working. Each creator picks one date,
-- stored on redemptions.event_at; deadlines and reminders use it first.

ALTER TABLE circuits
  ADD COLUMN IF NOT EXISTS event_dates TIMESTAMPTZ[],
  ADD COLUMN IF NOT EXISTS creator_costs TEXT,
  ADD COLUMN IF NOT EXISTS min_median_views INTEGER;

ALTER TABLE redemptions ADD COLUMN IF NOT EXISTS event_at TIMESTAMPTZ;

-- Existing one-time events: their single date becomes their one date.
UPDATE circuits SET event_dates = ARRAY[event_at]
 WHERE event_at IS NOT NULL AND event_dates IS NULL;

-- Allow 'both' as a platform choice.
DO $$
DECLARE c TEXT;
BEGIN
  SELECT conname INTO c FROM pg_constraint
   WHERE conrelid = 'circuits'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%required_platform%';
  IF c IS NOT NULL THEN EXECUTE format('ALTER TABLE circuits DROP CONSTRAINT %I', c); END IF;
END $$;
ALTER TABLE circuits ADD CONSTRAINT circuits_required_platform_check
  CHECK (required_platform IS NULL OR required_platform IN ('tiktok', 'instagram', 'either', 'both'));

-- Follower count for one platform (NULL if not connected).
CREATE OR REPLACE FUNCTION creator_platform_count(p_creator_id UUID, p_platform TEXT) RETURNS INTEGER
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT max(s.follower_count)::INT
    FROM creators c JOIN social_connections s ON s.profile_id = c.profile_id
   WHERE c.id = p_creator_id AND s.connection_type = 'oauth' AND s.platform = p_platform;
$$;

-- Median views over the last 30 days for one platform. Fewer than 3 videos counts as 0.
CREATE OR REPLACE FUNCTION creator_platform_median(p_creator_id UUID, p_platform TEXT) RETURNS INTEGER
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT CASE WHEN m.video_count >= 3 THEN m.median_views ELSE 0 END
                     FROM creator_median_views(p_creator_id) m WHERE m.platform = p_platform), 0);
$$;

-- Does this creator meet an event's follower + median criteria?
-- either/NULL: at least one platform meets both minimums. tiktok/instagram: that platform.
-- both: each platform meets both minimums.
CREATE OR REPLACE FUNCTION creator_meets_criteria(p_creator_id UUID, p_circuit circuits) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  plats TEXT[];
  ok_count INT := 0;
  p TEXT;
BEGIN
  plats := CASE WHEN p_circuit.required_platform IN ('tiktok', 'instagram') THEN ARRAY[p_circuit.required_platform]
                ELSE ARRAY['tiktok', 'instagram'] END;
  FOREACH p IN ARRAY plats LOOP
    IF creator_platform_count(p_creator_id, p) IS NOT NULL
       AND creator_platform_count(p_creator_id, p) >= COALESCE(p_circuit.min_followers, 0)
       AND creator_platform_median(p_creator_id, p) >= COALESCE(p_circuit.min_median_views, 0) THEN
      ok_count := ok_count + 1;
    END IF;
  END LOOP;
  RETURN CASE WHEN p_circuit.required_platform = 'both' THEN ok_count = 2 ELSE ok_count >= 1 END;
END $$;

-- Validate a picked date against the event's dates (NULL is fine for events without dates).
CREATE OR REPLACE FUNCTION pick_event_date(p_circuit circuits, p_event_at TIMESTAMPTZ) RETURNS TIMESTAMPTZ
LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF p_circuit.event_dates IS NULL OR array_length(p_circuit.event_dates, 1) IS NULL THEN RETURN NULL; END IF;
  IF array_length(p_circuit.event_dates, 1) = 1 AND p_event_at IS NULL THEN
    p_event_at := p_circuit.event_dates[1];
  END IF;
  IF p_event_at IS NULL OR NOT (p_event_at = ANY (p_circuit.event_dates)) THEN
    RAISE EXCEPTION 'Pick one of the event dates';
  END IF;
  IF p_event_at < now() THEN RAISE EXCEPTION 'That date has already passed'; END IF;
  RETURN p_event_at;
END $$;

-- Instant claim: now takes the picked date and checks median views / "both".
DROP FUNCTION IF EXISTS claim_current(UUID);
CREATE OR REPLACE FUNCTION claim_current(p_circuit_id UUID, p_event_at TIMESTAMPTZ DEFAULT NULL)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
DECLARE
  v_circuit    circuits%ROWTYPE;
  v_creator_id UUID;
  v_filled     INT;
  v_code_id    UUID;
  v_code       TEXT;
  v_red_id     UUID;
  v_status     TEXT;
  v_best       INT;
  v_when       TIMESTAMPTZ;
BEGIN
  SELECT id, status INTO v_creator_id, v_status FROM creators WHERE profile_id = auth.uid();
  IF v_creator_id IS NULL THEN RAISE EXCEPTION 'Only creators can claim tickets'; END IF;
  IF v_status IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'Your account is still being verified'; END IF;

  SELECT * INTO v_circuit FROM circuits WHERE id = p_circuit_id FOR UPDATE;
  IF v_circuit.id IS NULL OR NOT v_circuit.is_active THEN
    RAISE EXCEPTION 'This current is no longer available';
  END IF;
  IF v_circuit.event_at IS NOT NULL AND v_circuit.event_at < now() THEN
    RAISE EXCEPTION 'This event has already happened';
  END IF;
  v_when := pick_event_date(v_circuit, p_event_at);

  IF v_circuit.min_followers IS NOT NULL OR v_circuit.min_median_views IS NOT NULL OR v_circuit.required_platform = 'both' THEN
    IF NOT creator_meets_criteria(v_creator_id, v_circuit) THEN
      RAISE EXCEPTION 'You don''t meet the requirements for this current';
    END IF;
    v_best := creator_best_count(v_creator_id, CASE WHEN v_circuit.required_platform = 'both' THEN 'either' ELSE v_circuit.required_platform END);
    IF v_circuit.min_followers IS NOT NULL
       AND v_best < current_tier_threshold(v_circuit.min_followers, v_circuit.created_at) THEN
      RAISE EXCEPTION 'This current opens to your follower tier soon';
    END IF;
  END IF;

  SELECT id INTO v_red_id FROM redemptions
   WHERE circuit_id = p_circuit_id AND creator_id = v_creator_id;
  IF v_red_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM redemptions WHERE id = v_red_id
       AND status NOT IN ('cancelled', 'expired', 'declined', 'requested')
  ) THEN
    RAISE EXCEPTION 'You already claimed this current';
  END IF;

  SELECT count(*) INTO v_filled FROM redemptions
   WHERE circuit_id = p_circuit_id AND status IN ('approved', 'claimed', 'checked_in', 'completed');
  IF v_circuit.max_redemptions IS NOT NULL AND v_filled >= v_circuit.max_redemptions THEN
    RAISE EXCEPTION 'No tickets left';
  END IF;

  IF v_circuit.code_mode = 'list' THEN
    SELECT id, code INTO v_code_id, v_code FROM circuit_codes
     WHERE circuit_id = p_circuit_id AND redemption_id IS NULL AND NOT coalesce(is_used, false)
     ORDER BY created_at
     LIMIT 1
     FOR UPDATE SKIP LOCKED;
  ELSE
    SELECT id, code INTO v_code_id, v_code FROM circuit_codes
     WHERE circuit_id = p_circuit_id
     ORDER BY created_at
     LIMIT 1;
    v_code_id := NULL;
  END IF;
  IF v_code IS NULL THEN RAISE EXCEPTION 'No tickets left'; END IF;

  IF v_red_id IS NOT NULL THEN
    UPDATE redemptions
       SET status = 'approved', code = v_code, claimed_at = now(), event_at = v_when,
           requested_at = now(), responded_at = now(), access_details = NULL
     WHERE id = v_red_id;
  ELSE
    INSERT INTO redemptions (circuit_id, creator_id, status, code, claimed_at, requested_at, responded_at, event_at)
    VALUES (p_circuit_id, v_creator_id, 'approved', v_code, now(), now(), now(), v_when)
    RETURNING id INTO v_red_id;
  END IF;

  IF v_code_id IS NOT NULL THEN
    UPDATE circuit_codes SET redemption_id = v_red_id, is_used = true WHERE id = v_code_id;
  END IF;

  IF v_circuit.max_redemptions IS NOT NULL AND v_filled + 1 >= v_circuit.max_redemptions THEN
    UPDATE circuits SET is_active = false WHERE id = p_circuit_id;
  END IF;

  RETURN v_code;
END;
$function$;
GRANT EXECUTE ON FUNCTION claim_current(UUID, TIMESTAMPTZ) TO authenticated;

-- "I'll pick them": now takes the picked date and checks the same criteria.
DROP FUNCTION IF EXISTS request_current(UUID, DATE[], TEXT);
CREATE OR REPLACE FUNCTION request_current(
  p_circuit_id UUID, p_dates DATE[] DEFAULT NULL, p_note TEXT DEFAULT NULL, p_event_at TIMESTAMPTZ DEFAULT NULL
) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
DECLARE
  v_circuit circuits%ROWTYPE;
  v_creator UUID;
  v_status  TEXT;
  v_red     redemptions%ROWTYPE;
  v_dates   DATE[];
  v_when    TIMESTAMPTZ;
BEGIN
  SELECT id, status INTO v_creator, v_status FROM creators WHERE profile_id = auth.uid();
  IF v_creator IS NULL THEN RAISE EXCEPTION 'Only creators can request tickets'; END IF;
  IF v_status IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'Your account is still being verified'; END IF;

  SELECT * INTO v_circuit FROM circuits WHERE id = p_circuit_id;
  IF v_circuit.id IS NULL OR NOT v_circuit.is_active THEN RAISE EXCEPTION 'This event is no longer available'; END IF;
  IF v_circuit.approval_mode <> 'manual' THEN RAISE EXCEPTION 'Claim this event instead'; END IF;
  IF v_circuit.request_deadline IS NOT NULL AND v_circuit.request_deadline < now() THEN
    RAISE EXCEPTION 'The deadline to ask for tickets has passed';
  END IF;
  IF v_circuit.event_at IS NOT NULL AND v_circuit.event_at < now() THEN
    RAISE EXCEPTION 'This event has already happened';
  END IF;
  IF (v_circuit.min_followers IS NOT NULL OR v_circuit.min_median_views IS NOT NULL OR v_circuit.required_platform = 'both')
     AND NOT creator_meets_criteria(v_creator, v_circuit) THEN
    RAISE EXCEPTION 'You don''t meet the requirements for this event';
  END IF;
  v_when := pick_event_date(v_circuit, p_event_at);

  IF v_circuit.schedule_type = 'recurring' AND v_circuit.event_dates IS NULL THEN
    SELECT array_agg(DISTINCT d ORDER BY d) INTO v_dates FROM unnest(p_dates) d WHERE d >= current_date;
    IF v_dates IS NULL OR array_length(v_dates, 1) = 0 THEN RAISE EXCEPTION 'Pick at least one date that works for you'; END IF;
    IF array_length(v_dates, 1) > 3 THEN RAISE EXCEPTION 'Pick up to 3 dates'; END IF;
  END IF;

  SELECT * INTO v_red FROM redemptions WHERE circuit_id = p_circuit_id AND creator_id = v_creator;
  IF v_red.id IS NOT NULL THEN
    IF v_red.status = 'cancelled' THEN
      UPDATE redemptions SET status = 'requested', requested_at = now(), responded_at = NULL,
        delivery_method = NULL, code = NULL, confirmed_at = NULL, going_on = NULL, event_at = v_when,
        preferred_dates = v_dates, preference_note = nullif(btrim(p_note), '')
       WHERE id = v_red.id;
      RETURN;
    END IF;
    RAISE EXCEPTION 'You already asked for this event';
  END IF;

  INSERT INTO redemptions (circuit_id, creator_id, status, requested_at, preferred_dates, preference_note, event_at)
  VALUES (p_circuit_id, v_creator, 'requested', now(), v_dates, nullif(btrim(p_note), ''), v_when);
END $function$;
GRANT EXECUTE ON FUNCTION request_current(UUID, DATE[], TEXT, TIMESTAMPTZ) TO authenticated;

-- Creators who meet an event's criteria (used by notify-new-circuit for both modes).
CREATE OR REPLACE FUNCTION eligible_creator_ids(p_circuit_id UUID) RETURNS SETOF UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT cr.id FROM creators cr, circuits c
   WHERE c.id = p_circuit_id AND cr.status = 'approved' AND creator_meets_criteria(cr.id, c);
$$;
