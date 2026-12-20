// Adds `views` to Instagram videos/reels from the last 30 days (media insights,
// needs instagram_business_manage_insights). Best-effort: a failed lookup leaves
// the post without views, so it's left out of the median.
const IG_GRAPH = 'https://graph.instagram.com';
const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export async function addInstagramViews(posts: any[], accessToken: string): Promise<any[]> {
  const cutoff = Date.now() - WINDOW_MS;
  return Promise.all(posts.map(async (p) => {
    if (p?.media_type !== 'VIDEO' || !p.timestamp || Date.parse(p.timestamp) < cutoff) return p;
    try {
      const r = await (await fetch(
        `${IG_GRAPH}/${p.id}/insights?metric=views&access_token=${encodeURIComponent(accessToken)}`,
      )).json();
      const v = r?.data?.[0]?.values?.[0]?.value ?? r?.data?.[0]?.total_value?.value;
      return typeof v === 'number' ? { ...p, views: v } : p;
    } catch {
      return p;
    }
  }));
}
