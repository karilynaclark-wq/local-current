import React, { useEffect, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet,
  SafeAreaView, ScrollView, Alert, KeyboardAvoidingView, Platform, Image, Linking,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { useNavigation, useRoute } from '@react-navigation/native';
import { supabase } from '../../lib/supabase';
import { Redemption } from '../../types';
import { C, F, R, S } from '../../theme';
import { Icon, SocialIcon } from '../../components/Icon';
import { notifyUser } from '../../lib/notifications';
import { trackEvent } from '../../lib/analytics';

export default function SubmitPostScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const redemption: Redemption = route.params.redemption;

  // 'either' (or unset) means no specific platform is required.
  const rp = (redemption as any).circuit?.required_platform;
  const requiredPlatform: 'tiktok' | 'instagram' | null = rp === 'tiktok' || rp === 'instagram' ? rp : null;

  const [tiktokUrl, setTiktokUrl] = useState('');
  const [instagramUrl, setInstagramUrl] = useState('');
  const [share, setShare] = useState(false);
  const [loading, setLoading] = useState(false);
  // The tagged video we found on their account, if any: one tap to confirm.
  const [suggested, setSuggested] = useState<Suggested | null>(null);
  const [useSuggested, setUseSuggested] = useState(false);

  useEffect(() => {
    supabase.from('redemptions').select('suggested_post').eq('id', redemption.id).single()
      .then(({ data }) => {
        const sp = data?.suggested_post as Suggested | null;
        if (sp?.url) { setSuggested(sp); setUseSuggested(true); }
      });
  }, [redemption.id]);

  function isValidTikTokUrl(url: string) {
    return /^https?:\/\/([a-z]+\.)?tiktok\.com\/.+/i.test(url.trim());
  }

  function isValidInstagramUrl(url: string) {
    return /^https?:\/\/(www\.)?instagram\.com\/(p|reel|reels|tv)\/.+/i.test(url.trim());
  }

  async function handleSubmit() {
    const posts: { platform: 'tiktok' | 'instagram'; url: string }[] = [];
    if (useSuggested && suggested) {
      posts.push({ platform: suggested.platform, url: suggested.url });
    } else {
      if (!tiktokUrl && !instagramUrl) {
        Alert.alert('Required', 'Please paste the link to your video.');
        return;
      }
      if (requiredPlatform === 'tiktok' && !tiktokUrl) {
        Alert.alert('TikTok required', 'This event requires a TikTok post. Please add your TikTok link.');
        return;
      }
      if (requiredPlatform === 'instagram' && !instagramUrl) {
        Alert.alert('Instagram required', 'This event requires an Instagram post. Please add your Instagram link.');
        return;
      }
      if (tiktokUrl && !isValidTikTokUrl(tiktokUrl)) {
        Alert.alert('Invalid link', "That doesn't look like a TikTok link. Open your video in TikTok, tap Share, then Copy link.");
        return;
      }
      if (instagramUrl && !isValidInstagramUrl(instagramUrl)) {
        Alert.alert('Invalid link', "That doesn't look like an Instagram post link. Open your reel, tap Share, then Copy link.");
        return;
      }
      if (tiktokUrl) posts.push({ platform: 'tiktok', url: tiktokUrl.trim() });
      if (instagramUrl) posts.push({ platform: 'instagram', url: instagramUrl.trim() });
    }

    setLoading(true);
    try {
      for (const post of posts) {
        const { error } = await supabase.rpc('submit_post', {
          p_redemption_id: redemption.id, p_platform: post.platform, p_url: post.url, p_share: share,
        });
        if (error) throw error;
      }

      const businessProfileId = redemption.circuit?.business?.profile_id;
      if (businessProfileId) {
        const platforms = posts.map(p => p.platform === 'tiktok' ? 'TikTok' : 'Instagram').join(' & ');
        notifyUser(businessProfileId, 'New video posted! 📱', `A creator posted to ${platforms} for "${redemption.circuit?.title}"`);
      }

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      trackEvent('post_submitted', {
        redemption_id: redemption.id,
        circuit_title: redemption.circuit?.title,
        platforms: posts.map(p => p.platform),
        confirmed_suggestion: useSuggested && !!suggested,
        share_permission: share,
      });
      navigation.replace('PostSubmitted', {
        redemptionId: redemption.id,
        businessName: redemption.circuit?.business?.business_name,
      });
    } catch (e: any) {
      Alert.alert('Could not submit', e.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <TouchableOpacity onPress={() => navigation.goBack()} style={styles.back}>
            <Icon name="back" size={20} color={C.accent} />
          </TouchableOpacity>

          <Text style={styles.title}>Submit your video</Text>
          <Text style={styles.subtitle}>For: {redemption.circuit?.title}</Text>

          {suggested && useSuggested ? (
            <>
              <Text style={styles.hint}>We found this video on your {suggested.platform === 'tiktok' ? 'TikTok' : 'Instagram'}. Is it the one for this event?</Text>
              <TouchableOpacity style={styles.suggestCard} onPress={() => Linking.openURL(suggested.url)} activeOpacity={0.8}>
                {suggested.thumbnail
                  ? <Image source={{ uri: suggested.thumbnail }} style={styles.thumb} />
                  : <View style={[styles.thumb, styles.thumbEmpty]}><Icon name="film" size={22} color={C.muted} /></View>}
                <View style={{ flex: 1, gap: 4 }}>
                  <View style={styles.platformLabel}>
                    <SocialIcon kind={suggested.platform === 'tiktok' ? 'tt' : 'ig'} size={15} color={C.ink} />
                    {!!suggested.posted_at && <Text style={styles.optionalText}>{new Date(suggested.posted_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</Text>}
                  </View>
                  <Text style={styles.caption} numberOfLines={3}>{suggested.caption || 'View video'}</Text>
                </View>
              </TouchableOpacity>
            </>
          ) : (
            <>
              <Text style={styles.hint}>
                {requiredPlatform
                  ? `Paste the link to your ${requiredPlatform === 'tiktok' ? 'TikTok' : 'Instagram'} video. The other platform is optional.`
                  : 'Paste the link to your video. In TikTok or Instagram, tap Share, then Copy link.'}
              </Text>

              <View style={styles.fieldGroup}>
                <View style={styles.platformLabel}>
                  <SocialIcon kind="tt" size={18} color={C.ink} />
                  <Text style={styles.platformName}>TikTok</Text>
                  {requiredPlatform === 'tiktok' && <View style={styles.reqBadge}><Text style={styles.reqBadgeText}>Required</Text></View>}
                  {requiredPlatform === 'instagram' && <Text style={styles.optionalText}>Optional</Text>}
                </View>
                <TextInput
                  style={styles.input}
                  value={tiktokUrl}
                  onChangeText={setTiktokUrl}
                  placeholder="https://www.tiktok.com/@you/video/..."
                  placeholderTextColor={C.muted2}
                  autoCapitalize="none"
                  keyboardType="url"
                  autoCorrect={false}
                />
              </View>

              <View style={styles.fieldGroup}>
                <View style={styles.platformLabel}>
                  <SocialIcon kind="ig" size={18} color={C.ink} />
                  <Text style={styles.platformName}>Instagram</Text>
                  {requiredPlatform === 'instagram' && <View style={styles.reqBadge}><Text style={styles.reqBadgeText}>Required</Text></View>}
                  {requiredPlatform === 'tiktok' && <Text style={styles.optionalText}>Optional</Text>}
                </View>
                <TextInput
                  style={styles.input}
                  value={instagramUrl}
                  onChangeText={setInstagramUrl}
                  placeholder="https://www.instagram.com/reel/..."
                  placeholderTextColor={C.muted2}
                  autoCapitalize="none"
                  keyboardType="url"
                  autoCorrect={false}
                />
              </View>
            </>
          )}

          <TouchableOpacity style={styles.checkRow} onPress={() => setShare(v => !v)} activeOpacity={0.7}>
            <View style={[styles.box, share && styles.boxOn]}>
              {share && <Icon name="check" size={13} color="#fff" stroke={3} />}
            </View>
            <Text style={styles.checkText}>Local Current can share this video on its social accounts, with credit to you.</Text>
          </TouchableOpacity>

          <TouchableOpacity style={[styles.button, loading && styles.buttonDisabled]} onPress={handleSubmit} disabled={loading} accessibilityRole="button">
            <Text style={styles.buttonText}>
              {loading ? 'Submitting…' : suggested && useSuggested ? "Yes, that's my video" : 'Submit video'}
            </Text>
          </TouchableOpacity>

          {suggested && (
            <TouchableOpacity style={styles.altBtn} onPress={() => setUseSuggested(u => !u)}>
              <Text style={styles.altText}>{useSuggested ? 'Not this one? Paste a link' : 'Use the video we found'}</Text>
            </TouchableOpacity>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

type Suggested = {
  platform: 'tiktok' | 'instagram';
  url: string;
  caption: string | null;
  thumbnail: string | null;
  posted_at: string | null;
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.paper },
  scroll: { padding: 24, paddingBottom: 40 },
  back: { marginBottom: 24 },
  title: { fontFamily: F.displayXBold, fontWeight: '800', fontSize: 26, letterSpacing: -0.4, color: C.ink, marginBottom: 4 },
  subtitle: { fontFamily: F.bodySemi, fontSize: 14, color: C.accent, marginBottom: 8 },
  hint: { fontFamily: F.body, fontSize: 13, color: C.muted, marginBottom: 28, lineHeight: 18 },
  fieldGroup: { marginBottom: 24 },
  platformLabel: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  platformName: { fontFamily: F.bodySemi, fontSize: 14, color: C.ink },
  reqBadge: { backgroundColor: C.accent, borderRadius: R.pill, paddingHorizontal: 9, paddingVertical: 3 },
  reqBadgeText: { fontFamily: F.monoBold, fontSize: 10, color: '#fff', letterSpacing: 0.4 },
  optionalText: { fontFamily: F.body, fontSize: 12, color: C.muted2 },
  input: {
    fontFamily: F.body, borderWidth: 1.5, borderColor: C.line2, borderRadius: R.md,
    padding: 14, fontSize: 14, color: C.ink, backgroundColor: C.card,
  },
  button: {
    backgroundColor: C.accent, borderRadius: R.btn,
    padding: 16, alignItems: 'center', marginTop: 8, ...(S.button as any),
  },
  buttonDisabled: { opacity: 0.6, shadowOpacity: 0 },
  buttonText: { fontFamily: F.display, fontWeight: '700', fontSize: 16, color: '#fff' },
  suggestCard: { flexDirection: 'row', gap: 14, backgroundColor: C.card, borderRadius: R.md, borderWidth: 1, borderColor: C.line, padding: 12, marginBottom: 24 },
  thumb: { width: 72, height: 110, borderRadius: R.sm, backgroundColor: C.line },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  caption: { fontFamily: F.body, fontSize: 14, color: C.inkSoft, lineHeight: 19 },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 20 },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: C.line2, alignItems: 'center', justifyContent: 'center', backgroundColor: C.card },
  boxOn: { backgroundColor: C.accent, borderColor: C.accent },
  checkText: { flex: 1, fontFamily: F.body, fontSize: 14, color: C.inkSoft, lineHeight: 19 },
  altBtn: { alignItems: 'center', paddingVertical: 14 },
  altText: { fontFamily: F.bodySemi, fontSize: 14, color: C.accent },
});
