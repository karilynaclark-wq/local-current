// TikTok profile + stats for a valid access token. Throws when TikTok returns an
// error, so a hiccup on their side never overwrites real numbers with zeros.
import { fetchTikTokVideos } from './ttVideos.ts';

const TT_USER = 'https://open.tiktokapis.com/v2/user/info/';
const USER_FIELDS =
  'open_id,union_id,avatar_url,display_name,username,bio_description,is_verified,profile_deep_link,follower_count,following_count,likes_count,video_count';
const VIDEO_FIELDS =
  'id,title,video_description,duration,cover_image_url,share_url,view_count,like_count,comment_count,share_count,create_time';

/** `auth` = the creator has to connect again (access removed or token no longer valid). */
export class TikTokError extends Error {
  constructor(message: string, public auth: boolean) { super(message); }
}

export async function fetchTikTokData(accessToken: string) {
  const res = await fetch(`${TT_USER}?fields=${USER_FIELDS}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const body = await res.json().catch(() => null);
  const u = body?.data?.user;
  const code = body?.error?.code;
  if (!res.ok || (code && code !== 'ok') || !u?.open_id || typeof u.follower_count !== 'number') {
    throw new TikTokError(`TikTok user info failed (${res.status} ${code ?? 'no data'})`,
      res.status === 401 || code === 'access_token_invalid' || code === 'scope_not_authorized');
  }

  // Best-effort: if the videos can't be read, leave the saved ones alone.
  let posts: unknown[] | null = null;
  try { posts = await fetchTikTokVideos(accessToken, VIDEO_FIELDS, 30); } catch (_) { /* keep the old ones */ }

  return {
    external_user_id: u.open_id as string,
    username: (u.username ?? u.display_name ?? null) as string | null,
    avatar_url: u.avatar_url ?? null,
    profile_url: u.username ? `https://www.tiktok.com/@${u.username}` : null,
    bio: u.bio_description ?? null,
    is_verified: u.is_verified ?? false,
    profile_deep_link: u.profile_deep_link ?? null,
    follower_count: u.follower_count as number,
    following_count: u.following_count ?? 0,
    likes_count: u.likes_count ?? 0,
    media_count: u.video_count ?? 0,
    ...(posts ? { recent_posts: posts } : {}),
  };
}
