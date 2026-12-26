import React, { useEffect, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet,
  SafeAreaView, ScrollView, Alert, KeyboardAvoidingView, Platform, ActivityIndicator,
} from 'react-native';
import AtInput from '../../components/AtInput';
import AddressFields from '../../components/AddressFields';
import { EMPTY_ADDRESS, formatAddress, validateAddress, type AddressParts } from '../../lib/address';
import { useNavigation } from '@react-navigation/native';
import { supabase } from '../../lib/supabase';
import { trackEvent } from '../../lib/analytics';
import { ensureProfile, signOut } from '../../lib/auth';
import { C, F, R, S } from '../../theme';
import { Icon, SocialIcon } from '../../components/Icon';
import WelcomeFlow, { type WelcomePage } from '../../components/WelcomeFlow';
import {
  connectTikTok, connectInstagram, getConnections,
  type SocialConnection, type Platform as SocialApi, type ConnectResult,
} from '../../lib/socialConnect';
import { webLink } from '../../lib/webLink';

const CONNECTORS: Record<SocialApi, { label: string; kind: 'tt' | 'ig'; connect: () => Promise<ConnectResult> }> = {
  instagram: { label: 'Instagram', kind: 'ig', connect: connectInstagram },
  tiktok: { label: 'TikTok', kind: 'tt', connect: connectTikTok },
};

// Shown once, right after the business finishes sign-up.
const WELCOME_PAGES: WelcomePage[] = [
  { icon: 'sparkles', title: "You're in!", body: 'Welcome to Local Current. Chicago creators are ready to come to your events.', cta: 'Show me how it works' },
  { icon: 'ticket', title: 'Post an event', body: 'Add your event link and choose how many free tickets each creator gets.', cta: 'Next' },
  { icon: 'person', title: 'Pick how creators join', body: 'Let creators claim instantly with your codes, or see who\'s interested and pick who gets tickets.', cta: 'Next' },
  { icon: 'film', title: 'See the results', body: "Creators post an honest video within 48 hours, and you'll see views and engagement for every post.", cta: 'Next' },
  { icon: 'bell', title: 'Stay in the loop', body: "We'll let you know when creators claim or ask for tickets, and when their videos go live.", cta: 'Turn on notifications' },
];

export default function BusinessOnboardingScreen() {
  const navigation = useNavigation<any>();
  const [showWelcome, setShowWelcome] = useState(false);
  const [firstName, setFirstName] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [website, setWebsite] = useState('');
  const [description, setDescription] = useState('');
  const [address, setAddress] = useState<AddressParts>(EMPTY_ADDRESS);
  const [instagram, setInstagram] = useState('');
  const [tiktok, setTiktok] = useState('');
  const [loading, setLoading] = useState(false);
  const [verified, setVerified] = useState<Partial<Record<SocialApi, SocialConnection>>>({});
  const [connecting, setConnecting] = useState<SocialApi | null>(null);
  const [manualOpen, setManualOpen] = useState<Partial<Record<SocialApi, boolean>>>({});

  // The account already exists (SignUp, then VerifyEmail). Show any connected socials.
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) {
        getConnections().then(conns => {
          const v: Partial<Record<SocialApi, SocialConnection>> = {};
          for (const c of conns) if (c.connection_type === 'oauth') v[c.platform] = c;
          setVerified(v);
        }).catch(() => {});
      }
    });
  }, []);

  async function handleConnect(api: SocialApi) {
    const { label, connect } = CONNECTORS[api];
    setConnecting(api);
    try {
      const result = await connect();
      if (result === 'success') {
        const conn = (await getConnections()).find(c => c.platform === api);
        if (!conn) return;
        setVerified(v => ({ ...v, [api]: conn }));
        const h = conn.username?.replace(/^@/, '') ?? '';
        if (h) (api === 'instagram' ? setInstagram : setTiktok)(h);
      } else if (result === 'account_type') {
        Alert.alert('Personal account', 'Instagram only lets Business or Creator accounts connect. Just type your handle below instead.');
      } else if (result === 'not_configured') {
        Alert.alert('Coming soon', `${label} connection isn't available yet — type your handle below.`);
      } else if (result === 'error') {
        Alert.alert('Could not connect', `${label} connection failed. Please try again.`);
      }
    } catch (e: any) {
      Alert.alert('Error', e.message);
    } finally {
      setConnecting(null);
    }
  }

  async function handleSubmit() {
    if (!businessName) {
      Alert.alert('Required', 'Please enter your business name.');
      return;
    }
    const addressError = validateAddress(address);
    if (addressError) {
      Alert.alert('Address', addressError);
      return;
    }
    // Local Current is Chicago-only for now; turn away businesses outside Illinois.
    const st = address.state.trim().toUpperCase();
    if (st !== 'IL' && st !== 'ILLINOIS') {
      trackEvent('signup_blocked', { role: 'business', reason: 'outside_illinois' });
      Alert.alert('Sorry!', "We're only live in Chicago right now.");
      return;
    }
    setLoading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not signed in — please go back and create your account.');

      await ensureProfile();
      const { error: bizError } = await supabase.from('businesses').insert({
        profile_id: user.id,
        business_name: businessName.replace(/\b\w/g, c => c.toUpperCase()),
        website: webLink(website) ?? website.trim(),
        description,
        address: formatAddress(address),
        instagram_handle: instagram,
        tiktok_handle: tiktok,
        subscription_tier: 'starter',
      });
      if (bizError) throw bizError;
      setFirstName(String(user.user_metadata?.full_name ?? '').split(' ')[0]);
      trackEvent('signup_completed', { role: 'business' });
      setShowWelcome(true);
    } catch (e: any) {
      Alert.alert('Error', e.message);
    } finally {
      setLoading(false);
    }
  }

  if (showWelcome) {
    // Refreshing the session re-runs RootNavigator's check and opens the app.
    return <WelcomeFlow role="business" pages={WELCOME_PAGES} firstName={firstName} onDone={() => { supabase.auth.refreshSession(); }} />;
  }

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">

              <Text style={styles.title}>Tell us about your business</Text>
              <Text style={styles.subtitle}>This is what creators will see</Text>

              <Text style={styles.label}>Business name *</Text>
              <TextInput style={styles.input} value={businessName} onChangeText={setBusinessName} placeholder="Jo's Coffee" placeholderTextColor={C.muted2} />

              <Text style={styles.label}>Website</Text>
              <TextInput style={styles.input} value={website} onChangeText={setWebsite} placeholder="https://yourbusiness.com" placeholderTextColor={C.muted2} autoCapitalize="none" keyboardType="url" />

              <Text style={styles.label}>About</Text>
              <TextInput style={[styles.input, styles.multiline]} value={description} onChangeText={setDescription} placeholder="Tell creators what makes your business special..." placeholderTextColor={C.muted2} multiline numberOfLines={3} />

              <AddressFields value={address} onChange={setAddress} required />

              <Text style={styles.sectionHeader}>Social</Text>
              <Text style={styles.socialHint}>Make sure to include this if you want creators to tag you when they post about you!</Text>

              {(['instagram', 'tiktok'] as SocialApi[]).map(api => {
                const { label, kind } = CONNECTORS[api];
                const conn = verified[api];
                const value = api === 'instagram' ? instagram : tiktok;
                const setValue = api === 'instagram' ? setInstagram : setTiktok;
                return (
                  <View key={api}>
                    <Text style={styles.label}>{label}</Text>
                    {conn ? (
                      <View style={styles.verifiedCard}>
                        <SocialIcon kind={kind} size={18} color={C.ink} />
                        <Text style={styles.verifiedHandle}>@{(conn.username ?? value).replace(/^@/, '')}</Text>
                        <View style={styles.verifiedBadge}>
                          <Icon name="check" size={10} color={C.ok} />
                          <Text style={styles.verifiedBadgeText}>Verified</Text>
                        </View>
                      </View>
                    ) : (
                      <>
                        <TouchableOpacity style={styles.connectCard} onPress={() => handleConnect(api)} disabled={!!connecting} activeOpacity={0.85}>
                          {connecting === api ? (
                            <ActivityIndicator color={C.accent} />
                          ) : (
                            <>
                              <SocialIcon kind={kind} size={18} color={C.accent} />
                              <Text style={styles.connectCardTitle}>Connect {label}</Text>
                              <Icon name="arrow" size={16} color={C.accent} />
                            </>
                          )}
                        </TouchableOpacity>
                        {manualOpen[api] ? (
                          <View style={{ marginTop: 8 }}>
                            <AtInput value={value} onChangeText={setValue} placeholder="yourbusiness" />
                          </View>
                        ) : (
                          <TouchableOpacity onPress={() => setManualOpen(m => ({ ...m, [api]: true }))} activeOpacity={0.7}>
                            <Text style={styles.orText}>or type your handle instead</Text>
                          </TouchableOpacity>
                        )}
                      </>
                    )}
                  </View>
                );
              })}

              <TouchableOpacity style={[styles.button, loading && styles.buttonDisabled]} onPress={handleSubmit} disabled={loading}>
                <Text style={styles.buttonText}>{loading ? 'Setting up…' : 'Launch my dashboard'}</Text>
              </TouchableOpacity>
          <TouchableOpacity onPress={async () => { await signOut().catch(() => {}); navigation.reset({ index: 0, routes: [{ name: 'RoleSelect' }] }); }} style={{ alignItems: 'center', paddingVertical: 16 }}>
            <Text style={{ fontFamily: F.bodySemi, fontSize: 13.5, color: C.muted }}>Sign out</Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.paper },
  scroll: { padding: 24 },
  title: { fontFamily: F.displayXBold, fontWeight: '800', fontSize: 26, letterSpacing: -0.4, color: C.ink, marginBottom: 4 },
  subtitle: { fontFamily: F.body, fontSize: 14, color: C.muted, marginBottom: 24 },
  sectionHeader: { fontFamily: F.display, fontWeight: '700', fontSize: 15, color: C.ink, marginTop: 24, marginBottom: 4 },
  socialHint: { fontFamily: F.body, fontSize: 13, color: C.muted, lineHeight: 18, marginBottom: 12 },
  label: { fontFamily: F.bodySemi, fontSize: 13, color: C.inkSoft, marginTop: 14, marginBottom: 5 },
  input: {
    fontFamily: F.body, borderWidth: 1.5, borderColor: C.line2, borderRadius: R.md,
    padding: 13, fontSize: 15, color: C.ink, backgroundColor: C.card,
  },
  multiline: { height: 90, textAlignVertical: 'top' },
  connectCard: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: C.accentTint, borderRadius: R.md, padding: 13,
    borderWidth: 1.5, borderColor: C.accentSoft,
  },
  connectCardTitle: { flex: 1, fontFamily: F.bodyBold, fontSize: 15, color: C.ink },
  orText: { fontFamily: F.bodySemi, fontSize: 12.5, color: C.accent, textAlign: 'center', marginTop: 8, textDecorationLine: 'underline' },
  verifiedCard: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: C.okSoft, borderRadius: R.md, padding: 13,
    borderWidth: 1.5, borderColor: C.ok,
  },
  verifiedHandle: { flex: 1, fontFamily: F.bodyBold, fontSize: 15, color: C.ink },
  verifiedBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 3,
    backgroundColor: C.card, borderRadius: R.sm, paddingHorizontal: 6, paddingVertical: 2,
  },
  verifiedBadgeText: { fontFamily: F.bodySemi, fontSize: 10, color: C.ok },
  row: { flexDirection: 'row' },
  button: {
    backgroundColor: C.accent, borderRadius: R.btn,
    padding: 16, alignItems: 'center', marginTop: 28, marginBottom: 16, ...(S.button as any),
  },
  buttonDisabled: { opacity: 0.6, shadowOpacity: 0 },
  buttonText: { fontFamily: F.display, fontWeight: '700', fontSize: 16, color: '#fff' },
  betaBox: {
    backgroundColor: C.accentTint, borderRadius: R.md, padding: 13,
    borderWidth: 1, borderColor: C.accentSoft, marginBottom: 6,
  },
  betaBoxText: { fontFamily: F.body, fontSize: 13, color: C.accent, lineHeight: 19 },
});
