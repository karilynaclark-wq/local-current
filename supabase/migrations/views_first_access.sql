-- First access follows whichever minimum the business chose.
-- Followers: unchanged (150K+ first, a new group every 2 hours down to the minimum).
-- Median views: 50K+ first, a new group every 2 hours down to the minimum.
--
-- An event is views-based when min_median_views is set (0 = any) and it has no follower
-- minimum. Older events have min_median_views NULL, so they stay follower-based.
-- Only functions change: no table or data changes.

CREATE OR REPLACE FUNCTION uses_views_criteria(p_circuit circuits) RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE AS $$
  SELECT p_circuit.min_median_views IS NOT NULL AND coalesce(p_circuit.min_followers, 0) = 0;
$$;

-- Keep in sync with MIN_VIEW_OPTIONS (src/lib/eligibility.ts), notify-new-circuit and send-email.
CREATE OR REPLACE FUNCTION current_views_threshold(p_min INT, p_created TIMESTAMPTZ) RETURNS INT
LANGUAGE sql STABLE AS $$
  WITH stages AS (
    SELECT v, row_number() OVER (ORDER BY v DESC) - 1 AS idx
      FROM unnest(ARRAY[50000, 25000, 10000, 5000, 1000, 500, 0]) AS v
     WHERE v >= p_min
  )
  SELECT coalesce(
    (SELECT v FROM stages
      WHERE idx = LEAST(
        GREATEST(floor(extract(epoch FROM now() - coalesce(p_created, now())) / 7200)::int, 0),
        (SELECT count(*) - 1 FROM stages)::int)),
    p_min);
$$;

-- Best 30-day median on the platforms an event allows (fewer than 3 videos counts as 0).
CREATE OR REPLACE FUNCTION creator_best_median(p_creator_id UUID, p_platform TEXT) RETURNS INT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN p_platform IN ('tiktok', 'instagram') THEN creator_platform_median(p_creator_id, p_platform)
              ELSE GREATEST(creator_platform_median(p_creator_id, 'tiktok'),
                            creator_platform_median(p_creator_id, 'instagram')) END;
$$;

-- Creators who meet an event's criteria, with their best median (notify-new-circuit only).
CREATE OR REPLACE FUNCTION eligible_creator_views(p_circuit_id UUID) RETURNS TABLE(creator_id UUID, best_views INT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT cr.id, creator_best_median(cr.id, c.required_platform)
    FROM creators cr, circuits c
   WHERE c.id = p_circuit_id AND cr.status = 'approved' AND creator_meets_criteria(cr.id, c);
$$;
REVOKE EXECUTE ON FUNCTION eligible_creator_views(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION eligible_creator_views(UUID) TO service_role;

-- Instant claim: same as event_setup_v2.sql, plus the views-based check.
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
    IF uses_views_criteria(v_circuit) THEN
      IF creator_best_median(v_creator_id, v_circuit.required_platform)
         < current_views_threshold(v_circuit.min_median_views, v_circuit.created_at) THEN
        RAISE EXCEPTION 'This current opens to more creators soon. Check back in a bit';
      END IF;
    ELSE
    v_best := creator_best_count(v_creator_id, CASE WHEN v_circuit.required_platform = 'both' THEN 'either' ELSE v_circuit.required_platform END);
    IF v_circuit.min_followers IS NOT NULL
       AND v_best < current_tier_threshold(v_circuit.min_followers, v_circuit.created_at) THEN
      RAISE EXCEPTION 'This current opens to your follower tier soon';
    END IF;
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
