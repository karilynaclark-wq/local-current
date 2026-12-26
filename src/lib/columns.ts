// Columns the app may read about other people. ZIP codes, strike counts and card
// details are blocked by the database, so `*` fails on these two tables. Your own
// private fields come from the creator_private_info() and my_reviews() functions.
export const BUSINESS_COLS =
  'id, profile_id, business_name, description, address, city, website, instagram_handle, tiktok_handle, created_at';
export const CREATOR_COLS =
  'id, profile_id, status, bio, niche, city, instagram_handle, tiktok_handle, main_platform, follower_range, secondary_platform, secondary_follower_range, tiktok_verified, instagram_verified, ai_summary, created_at';
/** An event with its business. */
export const EVENT_WITH_BUSINESS = `*, business:businesses(${BUSINESS_COLS})` as const;
