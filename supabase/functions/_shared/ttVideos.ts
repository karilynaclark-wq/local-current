// Fetch a creator's latest TikTok videos, up to `limit`. TikTok returns at most
// 20 per request, so page with the cursor until we have enough.
const TT_VIDEOS = 'https://open.tiktokapis.com/v2/video/list/';

export async function fetchTikTokVideos(accessToken: string, fields: string, limit = 30): Promise<unknown[]> {
  const videos: unknown[] = [];
  let cursor: number | undefined;
  while (videos.length < limit) {
    const res = await fetch(`${TT_VIDEOS}?fields=${fields}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ max_count: Math.min(20, limit - videos.length), ...(cursor ? { cursor } : {}) }),
    });
    const body = await res.json();
    if (!res.ok || (body?.error?.code && body.error.code !== 'ok')) {
      throw new Error(`TikTok videos failed (${res.status} ${body?.error?.code ?? ''})`);
    }
    const data = body?.data;
    videos.push(...(data?.videos ?? []));
    if (!data?.has_more || !data?.cursor) break;
    cursor = data.cursor;
  }
  return videos.slice(0, limit);
}
