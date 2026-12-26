-- ── Pre-launch fixes, part B ────────────────────────────────────────────────
-- RUN ONLY AFTER the next app version (1.2.0) is live in the App Store. Version
-- 1.1.0 asks for every column, so its event list and profiles stop loading.
--
-- Hides from other signed-in people: ZIP and strike counts, Stripe/card fields,
-- who wrote anonymous reviews, and problem reports. Owners and admins read theirs
-- through creator_private_info(), my_reviews() and admin_claim_reports().

DO $$ DECLARE t RECORD; cols TEXT; BEGIN
  FOR t IN SELECT * FROM (VALUES
    ('creators',    ARRAY['zip_code', 'no_show_count', 'late_post_count', 'missed_post_count', 'outside_chicago', 'hidden']),
    ('businesses',  ARRAY['stripe_customer_id', 'card_brand', 'card_last4']),
    ('redemptions', ARRAY['business_rating', 'business_public_review', 'business_private_review', 'business_app_feedback',
                          'business_rated_at', 'business_rating_notified', 'business_review_anonymous',
                          'creator_rating', 'creator_review', 'creator_review_anonymous', 'creator_rated_at', 'creator_rating_notified',
                          'problem_report_type', 'problem_report_details', 'problem_reported_at'])
  ) v(tbl, hide) LOOP
    SELECT string_agg(quote_ident(column_name), ', ') INTO cols FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = t.tbl AND column_name <> ALL (t.hide);
    EXECUTE format('REVOKE SELECT ON %I FROM anon, authenticated', t.tbl);
    EXECUTE format('GRANT SELECT (%s) ON %I TO authenticated', cols, t.tbl);
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
