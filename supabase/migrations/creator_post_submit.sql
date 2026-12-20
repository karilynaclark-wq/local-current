-- Creators submit (or one-tap confirm) their video after the event.
-- Auto-import no longer creates posts: it stores the tagged video it found as a
-- suggestion on the claim, and the creator confirms it or pastes a link.

ALTER TABLE redemptions ADD COLUMN IF NOT EXISTS suggested_post JSONB;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS share_permission BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION submit_post(
  p_redemption_id UUID, p_platform TEXT, p_url TEXT, p_share BOOLEAN DEFAULT false
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_creator UUID;
  r RECORD;
  v_url TEXT := btrim(p_url);
  s JSONB;
  v_from_suggestion BOOLEAN := false;
  v_post UUID;
BEGIN
  SELECT id INTO v_creator FROM creators WHERE profile_id = auth.uid();
  IF v_creator IS NULL THEN RAISE EXCEPTION 'Creator account required'; END IF;

  SELECT rd.*, c.business_id, c.event_at INTO r
    FROM redemptions rd JOIN circuits c ON c.id = rd.circuit_id
   WHERE rd.id = p_redemption_id AND rd.creator_id = v_creator;
  IF r IS NULL THEN RAISE EXCEPTION 'Event not found'; END IF;
  IF r.status NOT IN ('approved', 'claimed', 'checked_in', 'completed') THEN
    RAISE EXCEPTION 'This event is closed';
  END IF;

  IF p_platform = 'tiktok' AND v_url !~* '^https?://([a-z]+\.)?tiktok\.com/.+' THEN
    RAISE EXCEPTION 'That doesn''t look like a TikTok link';
  ELSIF p_platform = 'instagram' AND v_url !~* '^https?://(www\.)?instagram\.com/(p|reel|reels|tv)/.+' THEN
    RAISE EXCEPTION 'That doesn''t look like an Instagram post link';
  ELSIF p_platform NOT IN ('tiktok', 'instagram') THEN
    RAISE EXCEPTION 'Unknown platform';
  END IF;

  s := r.suggested_post;
  v_from_suggestion := s IS NOT NULL AND s->>'platform' = p_platform AND s->>'url' = v_url;

  SELECT id INTO v_post FROM posts WHERE redemption_id = r.id AND platform = p_platform LIMIT 1;
  IF v_post IS NOT NULL THEN
    UPDATE posts SET video_url = v_url, share_permission = p_share,
      external_post_id = CASE WHEN v_from_suggestion THEN s->>'id' ELSE NULL END
     WHERE id = v_post;
  ELSE
    INSERT INTO posts (redemption_id, creator_id, business_id, video_url, platform, share_permission,
                       external_post_id, caption, thumbnail_url, posted_at, views, likes, comments, shares,
                       submitted_at, stats_updated_at, source)
    VALUES (r.id, v_creator, r.business_id, v_url, p_platform, p_share,
            CASE WHEN v_from_suggestion THEN s->>'id' END,
            CASE WHEN v_from_suggestion THEN s->>'caption' END,
            CASE WHEN v_from_suggestion THEN s->>'thumbnail' END,
            CASE WHEN v_from_suggestion THEN (s->>'posted_at')::timestamptz END,
            CASE WHEN v_from_suggestion THEN (s->>'views')::int END,
            CASE WHEN v_from_suggestion THEN (s->>'likes')::int END,
            CASE WHEN v_from_suggestion THEN (s->>'comments')::int END,
            CASE WHEN v_from_suggestion THEN (s->>'shares')::int END,
            now(), CASE WHEN v_from_suggestion THEN now() END,
            CASE WHEN v_from_suggestion THEN 'auto' ELSE 'manual' END)
    RETURNING id INTO v_post;
  END IF;

  UPDATE redemptions SET
    status = 'completed',
    checked_in_at = COALESCE(checked_in_at, r.event_at, now()),
    redeemed_at = COALESCE(redeemed_at, now()),
    suggested_post = NULL
   WHERE id = r.id;
  RETURN v_post;
END $$;

GRANT EXECUTE ON FUNCTION submit_post(UUID, TEXT, TEXT, BOOLEAN) TO authenticated;

-- Change share permission later (from the event page).
CREATE OR REPLACE FUNCTION set_post_share_permission(p_post_id UUID, p_share BOOLEAN) RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE posts SET share_permission = p_share
   WHERE id = p_post_id AND creator_id = (SELECT id FROM creators WHERE profile_id = auth.uid());
$$;
GRANT EXECUTE ON FUNCTION set_post_share_permission(UUID, BOOLEAN) TO authenticated;
