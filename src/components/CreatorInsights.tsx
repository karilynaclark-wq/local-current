// Creator profile stats: verified follower pills plus a "local" pill from the
// AI summary of recent posts (creators.ai_summary, written by summarize-creator).

import React, { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { View, Text, StyleSheet, TouchableOpacity, Linking, Modal } from 'react-native';
import { C, F, R } from '../theme';
import { Icon, SocialIcon } from './Icon';

export interface AiSummary {
  local_share: number | null;
  local_basis?: { chicago: number; elsewhere: number; unknown: number };
  bio_location?: 'chicago' | 'elsewhere' | 'unknown';
  neighborhoods: string[];
  topics: string[];
}

export interface FollowerCount {
  platform: 'tiktok' | 'instagram';
  count: number;
  verified: boolean;
  url?: string | null;
}

// Below this many placeable posts, a local share is too noisy to show.
const MIN_PLACED_POSTS = 3;
// At or above this share, lead with "They're local".
const LOCAL_THRESHOLD = 0.5;

/** 6323 → "6.3K", 1448 → "1.4K", 820 → "820". */
export function compactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, '')}K`;
  return String(n);
}

// Fewer videos than this in the window and a median isn't meaningful.
const MIN_VIDEOS = 3;

export default function CreatorInsights({ counts, summary, isOwn = false, creatorId }: {
  creatorId?: string | null;
  counts: FollowerCount[];
  summary?: AiSummary | null;
  isOwn?: boolean;
}) {
  const placed = (summary?.local_basis?.chicago ?? 0) + (summary?.local_basis?.elsewhere ?? 0);
  const share = summary?.local_share;
  // Only ever positive: shown when ≥50% of placeable posts are Chicago. Otherwise
  // (under 50%, too few posts, or only the bio says Chicago) we can't verify: show nothing.
  const postsLocal = share != null && placed >= MIN_PLACED_POSTS && share >= LOCAL_THRESHOLD;
  const showLocal = postsLocal;
  const pct = postsLocal ? Math.round(share! * 100) : 0;
  const [showWhy, setShowWhy] = useState(false);
  const [medians, setMedians] = useState<Record<string, { median: number; top: { views: number; url: string | null }[] }>>({});
  // Videos in the window per platform; null until loaded so the empty note never flashes.
  const [videoCounts, setVideoCounts] = useState<Record<string, number> | null>(null);
  const [showTop, setShowTop] = useState<'tiktok' | 'instagram' | null>(null);

  useEffect(() => {
    if (!creatorId) return;
    supabase.rpc('creator_median_views', { p_creator_id: creatorId }).then(({ data, error }) => {
      if (error) return;
      const m: typeof medians = {};
      const n: Record<string, number> = {};
      for (const r of (data ?? []) as any[]) {
        n[r.platform] = r.video_count;
        if (r.video_count < MIN_VIDEOS) continue;
        m[r.platform] = {
          median: r.median_views,
          top: (r.top_views ?? []).map((v: number, i: number) => ({ views: v, url: r.top_urls?.[i] ?? null })),
        };
      }
      setMedians(m);
      setVideoCounts(n);
    });
  }, [creatorId]);
  const medianRows = (['tiktok', 'instagram'] as const).filter(p => medians[p] != null);

  return (
    <View style={styles.wrap}>
      {showLocal && (
        <TouchableOpacity style={styles.local} onPress={() => setShowWhy(true)} activeOpacity={0.7}>
          <Icon name="pin" size={15} color={C.muted} />
          <Text style={styles.localText}>{`${pct}% of recent posts are about Chicago`}</Text>
          <Icon name="chevron-right" size={14} color={C.muted} />
        </TouchableOpacity>
      )}

      {counts.length > 0 && (
        <View style={styles.stats}>
          {counts.map(c => {
            const m = medians[c.platform];
            return (
              <View key={c.platform} style={styles.statRow}>
                <TouchableOpacity style={styles.statLeft} disabled={!c.url} onPress={() => c.url && Linking.openURL(c.url)} activeOpacity={0.7}>
                  <View style={styles.statIcon}><SocialIcon kind={c.platform === 'tiktok' ? 'tt' : 'ig'} size={20} color={C.ink} /></View>
                  <Text style={styles.statText}><Text style={styles.statNum}>{compactCount(c.count)}</Text> followers</Text>
                </TouchableOpacity>
                {m ? (
                  <TouchableOpacity style={styles.statRight} onPress={() => setShowTop(c.platform)} activeOpacity={0.7}>
                    <Text style={styles.statText}><Text style={styles.statNum}>{compactCount(m.median)}</Text> median views</Text>
                    <Icon name="chevron-right" size={14} color={C.muted} />
                  </TouchableOpacity>
                ) : (
                  <View style={styles.statRight}>
                    {videoCounts && (
                      <Text style={styles.statText}>
                        {videoCounts[c.platform] ? 'Few recent' : 'No recent'} {c.platform === 'instagram' ? 'reels' : 'videos'}
                      </Text>
                    )}
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}

      <Modal visible={!!showTop} transparent animationType="fade" onRequestClose={() => setShowTop(null)}>
        <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={() => setShowTop(null)}>
          <View style={styles.box} onStartShouldSetResponder={() => true}>
            {medianRows.filter(p => p === showTop).map(p => (
              <View key={p} style={{ gap: 10 }}>
                <Text style={styles.boxTitle}>{compactCount(medians[p].median)} median views</Text>
                <Text style={styles.boxBody}>
                  Half of {isOwn ? 'your' : 'their'} {p === 'tiktok' ? 'TikToks' : 'Instagram reels'} from the last 30 days got more views than this, and half got fewer.
                </Text>
                <Text style={styles.boxHead}>Why this matters</Text>
                <Text style={styles.boxBody}>
                  {isOwn
                    ? 'It shows what your typical video gets, so businesses can get a general sense of what to expect.'
                    : 'It shows what a typical video gets, so you can get a general sense of what to expect.'}
                </Text>
                <Text style={styles.boxHead}>{isOwn ? 'Your' : 'Their'} biggest hits</Text>
                <Text style={styles.boxBody}>
                  {isOwn ? "You've also had some recent standouts. Here are your top 3 in the last 30 days:" : "They've also had some recent standouts. Here are their top 3 in the last 30 days:"}
                </Text>
                <View style={{ gap: 6 }}>
                  {medians[p].top.map((t, i) => (
                    <TouchableOpacity key={i} style={styles.topRow} disabled={!t.url} onPress={() => t.url && Linking.openURL(t.url)} activeOpacity={0.7}>
                      <Text style={styles.topRank}>#{i + 1}</Text>
                      <Text style={styles.topViews}>{compactCount(t.views)} views</Text>
                      {t.url && <Icon name="link" size={13} color={C.accent} />}
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            ))}
            <TouchableOpacity style={styles.boxBtn} onPress={() => setShowTop(null)} activeOpacity={0.85}>
              <Text style={styles.boxBtnText}>Done</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>

      <Modal visible={showWhy} transparent animationType="fade" onRequestClose={() => setShowWhy(false)}>
        <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={() => setShowWhy(false)}>
          <View style={styles.box} onStartShouldSetResponder={() => true}>
            <Text style={styles.boxTitle}>{pct}% about Chicago</Text>
            <Text style={styles.boxBody}>
              We read the captions on {isOwn ? 'your' : 'their'} recent posts. Of the ones that mention a place, {pct}% are about Chicago.
            </Text>
            <Text style={styles.boxHead}>Why this matters</Text>
            <Text style={styles.boxBody}>
              {isOwn
                ? 'Businesses want to reach people nearby, so they look for creators who post about Chicago.'
                : 'Creators who post about Chicago are a better fit for reaching people nearby.'}
            </Text>
            <TouchableOpacity style={styles.boxBtn} onPress={() => setShowWhy(false)} activeOpacity={0.85}>
              <Text style={styles.boxBtnText}>Got it</Text>
            </TouchableOpacity>
            {isOwn && (<>
            <Text style={styles.boxFine}>Think this stat is inaccurate?</Text>
            <TouchableOpacity
              onPress={() => Linking.openURL(`mailto:hello@localcurrentapp.com?subject=${encodeURIComponent('My local stat looks wrong')}&body=${encodeURIComponent(`My profile says ${pct}% of my recent posts are about Chicago, but I think that's inaccurate because: `)}`)}
            >
              <Text style={styles.boxLink}>Let us know</Text>
            </TouchableOpacity>
            </>)}
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(36,29,23,0.55)', justifyContent: 'center', padding: 28 },
  box: { backgroundColor: C.card, borderRadius: R.lg, padding: 24, gap: 10 },
  boxTitle: { fontFamily: F.displayXBold, fontWeight: '800', fontSize: 20, color: C.ink },
  boxHead: { fontFamily: F.bodyBold, fontSize: 15, color: C.ink, marginTop: 6, marginBottom: -6 },
  boxBody: { fontFamily: F.body, fontSize: 15, lineHeight: 22, color: C.inkSoft },
  boxFine: { fontFamily: F.body, fontSize: 12.5, lineHeight: 18, color: C.muted, textAlign: 'center' },
  boxBtn: { backgroundColor: C.accent, borderRadius: R.btn, padding: 14, alignItems: 'center', marginTop: 6, marginBottom: 4 },
  boxBtnText: { fontFamily: F.display, fontWeight: '700', fontSize: 15, color: '#fff' },
  boxLink: { fontFamily: F.bodySemi, fontSize: 13, color: C.accent, textAlign: 'center', textDecorationLine: 'underline', marginTop: -6 },
  wrap: { alignItems: 'center', gap: 14, alignSelf: 'stretch' },
  stats: { alignSelf: 'stretch', borderTopWidth: 1, borderTopColor: C.line, paddingTop: 8 },
  statRow: { flexDirection: 'row', alignItems: 'center', alignSelf: 'center', paddingVertical: 10 },
  statLeft: { width: 160, flexDirection: 'row', alignItems: 'center', gap: 14 },
  statIcon: { width: 28, alignItems: 'center' },
  statRight: { minWidth: 150, flexDirection: 'row', alignItems: 'center', gap: 6 },
  statText: { fontFamily: F.body, fontSize: 15, color: C.muted },
  statNum: { fontFamily: F.bodyBold, color: C.ink },
  pills: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 },
  pill: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: C.card, borderRadius: R.pill, borderWidth: 1, borderColor: C.line,
    paddingHorizontal: 16, paddingVertical: 10,
  },
  pillText: { fontFamily: F.display, fontWeight: '700', fontSize: 15, color: C.ink },
  check: { width: 14, height: 14, borderRadius: 7, backgroundColor: '#5E9A55', alignItems: 'center', justifyContent: 'center' },
  local: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  localText: { fontFamily: F.body, fontSize: 14.5, color: C.inkSoft },
  localLead: { fontFamily: F.bodyBold, color: C.inkSoft },
  medians: { alignItems: 'center', gap: 4 },
  mediansLabel: { fontFamily: F.body, fontSize: 12, color: C.muted },
  mediansRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  medianItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  medianNum: { fontFamily: F.bodySemi, fontSize: 14, color: C.ink },
  topHead: { fontFamily: F.bodyBold, fontSize: 14, color: C.ink },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, paddingHorizontal: 12, backgroundColor: C.paper, borderRadius: R.sm },
  topRank: { fontFamily: F.mono, fontSize: 12, color: C.muted },
  topViews: { flex: 1, fontFamily: F.bodySemi, fontSize: 14, color: C.ink },
} as any);
