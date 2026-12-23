-- Each smaller follower tier now opens 2 hours after the last one (was 24 hours).
CREATE OR REPLACE FUNCTION current_tier_threshold(p_min INT, p_created TIMESTAMPTZ) RETURNS INT
LANGUAGE sql STABLE AS $$
  WITH stages AS (
    SELECT v, row_number() OVER (ORDER BY v DESC) - 1 AS idx
      FROM unnest(ARRAY[150000, 100000, 50000, 25000, 10000, 5000, 0]) AS v
     WHERE v >= p_min
  )
  SELECT coalesce(
    (SELECT v FROM stages
      WHERE idx = LEAST(
        GREATEST(floor(extract(epoch FROM now() - coalesce(p_created, now())) / 7200)::int, 0),
        (SELECT count(*) - 1 FROM stages)::int)),
    p_min);
$$;
