-- Median views per video over the last 30 days, per connected platform.
-- Read from social_connections.recent_posts (last 30 posts, refreshed by the sync jobs):
--   TikTok:    view_count + create_time (unix seconds)
--   Instagram: views (added by the sync from media insights) + timestamp; videos/reels only
DROP FUNCTION IF EXISTS creator_median_views(UUID);
CREATE FUNCTION creator_median_views(p_creator_id UUID)
RETURNS TABLE(platform TEXT, median_views INTEGER, video_count INTEGER, top_views INTEGER[], top_urls TEXT[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH vids AS (
    SELECT s.platform,
           CASE s.platform WHEN 'tiktok' THEN (p->>'view_count')::BIGINT ELSE (p->>'views')::BIGINT END AS views,
           CASE s.platform WHEN 'tiktok' THEN to_timestamp((p->>'create_time')::BIGINT)
                           ELSE (p->>'timestamp')::TIMESTAMPTZ END AS posted_at,
           COALESCE(p->>'share_url', p->>'permalink') AS url
      FROM creators c
      JOIN social_connections s ON s.profile_id = c.profile_id AND s.connection_type = 'oauth'
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.recent_posts, '[]'::jsonb)) p
     WHERE c.id = p_creator_id
       AND (s.platform = 'tiktok' OR p->>'media_type' = 'VIDEO')
  )
  SELECT platform,
         (percentile_cont(0.5) WITHIN GROUP (ORDER BY views))::INT,
         count(*)::INT,
         (array_agg(views::INT ORDER BY views DESC))[1:3],
         (array_agg(url ORDER BY views DESC))[1:3]
    FROM vids
   WHERE views IS NOT NULL AND posted_at >= now() - interval '30 days'
   GROUP BY platform;
$$;
GRANT EXECUTE ON FUNCTION creator_median_views(UUID) TO authenticated;
