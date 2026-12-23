-- Hide a creator from businesses and other creators (they can still log in).
-- Run on production 2026-12-23.
ALTER TABLE creators ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT false;

ALTER POLICY "Anyone can read approved creators" ON creators
  USING (status = 'approved' AND NOT hidden);

ALTER POLICY "Authenticated users can read approved creators" ON creators
  USING ((status = 'approved' AND NOT hidden) OR profile_id = auth.uid());
