import React, { useEffect, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet, Modal,
  SafeAreaView, ScrollView, Alert, KeyboardAvoidingView, Platform,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { supabase } from '../../lib/supabase';
import { addCard, BILLING_ENABLED, getBilling, PRICE_PER_VIDEO } from '../../lib/billing';
import { trackEvent } from '../../lib/analytics';
import { C, F, R, S } from '../../theme';
import { Icon } from '../../components/Icon';
import { chicagoOnDay } from '../../lib/time';
import DatePicker from '../../components/DatePicker';
import DateTimePicker from '@react-native-community/datetimepicker';
import { MIN_FOLLOWER_OPTIONS, MIN_VIEW_OPTIONS, minFollowersLabel } from '../../lib/eligibility';
import { webLink } from '../../lib/webLink';

const FOLLOWER_RANGES = ['Under 1K', '1K–5K', '5K–10K', '10K–50K', '50K–100K', '100K+'];

// Tier upper bounds, for filling the legacy range fields from a numeric minimum.
const TIER_UPPER: Record<string, number> = {
  'Under 1K': 1_000, '1K–5K': 5_000, '5K–10K': 10_000,
  '10K–50K': 50_000, '50K–100K': 100_000, '100K+': Infinity,
};
const MAX_CREATORS = 50;
/** "8pm", "7:30 PM", "19:00" → [hours, minutes], or null. */
function parseTime(t: string): [number, number] | null {
  const m = t.trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/);
  if (!m) return null;
  let h = +m[1]; const min = m[2] ? +m[2] : 0;
  if (min > 59) return null;
  if (m[3]) { if (h < 1 || h > 12) return null; h = (h % 12) + (m[3].startsWith('p') ? 12 : 0); }
  else if (h > 23) return null;
  return [h, min];
}

/** 11:59 PM on the given day. */
function endOfDay(d: Date): Date {
  return chicagoOnDay(d, 23, 59);
}

/** One code per line (commas also work); blanks and duplicates dropped. */
function parseCodes(raw: string): string[] {
  return [...new Set(raw.split(/[\n,]+/).map(c => c.trim()).filter(Boolean))];
}

function InfoModal({ visible, title, body, onClose }: { visible: boolean; title: string; body: string; onClose: () => void }) {
  return (
    <Modal visible={visible} transparent animationType="fade">
      <TouchableOpacity style={modalStyles.overlay} activeOpacity={1} onPress={onClose}>
        <View style={modalStyles.box}>
          <Text style={modalStyles.title}>{title}</Text>
          <Text style={modalStyles.body}>{body}</Text>
          <TouchableOpacity style={modalStyles.btn} onPress={onClose}>
            <Text style={modalStyles.btnText}>Got it</Text>
          </TouchableOpacity>
        </View>
      </TouchableOpacity>
    </Modal>
  );
}

const modalStyles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center', padding: 32 },
  box: { backgroundColor: C.card, borderRadius: R.lg, padding: 24, width: '100%', ...(S.menu as any) },
  title: { fontFamily: F.display, fontWeight: '700', fontSize: 16, color: C.ink, marginBottom: 10 },
  body: { fontFamily: F.body, fontSize: 14, color: C.muted, lineHeight: 22, marginBottom: 20 },
  btn: { backgroundColor: C.accent, borderRadius: R.btn, padding: 13, alignItems: 'center' },
  btnText: { fontFamily: F.bodySemi, color: '#fff', fontSize: 15 },
} as any);

const MAX_DATES = 10;
const MAX_TICKETS = 10;
type PlatformChoice = 'tiktok' | 'instagram' | 'either' | 'both';
const PLATFORM_LABEL: Record<PlatformChoice, string> = { tiktok: 'TikTok only', instagram: 'Instagram only', either: 'Either', both: 'Both' };

const fmtDate = (d: Date) =>
  d.toLocaleDateString('en-US', { timeZone: 'America/Chicago', weekday: 'short', month: 'short', day: 'numeric' }) + ' at ' +
  d.toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });
const fmtDay = (d: Date) => d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const kLabel = (n: number) => (n >= 1000 ? `${n / 1000}K` : String(n));

const B = ({ children }: { children: React.ReactNode }) => <Text style={{ fontFamily: F.bodySemi, color: C.ink }}>{children}</Text>;

export default function CreateCircuitScreen() {
  const navigation = useNavigation<any>();
  const [businessId, setBusinessId] = useState<string | null>(null);
  const [step, setStep] = useState(1);
  const [backToReview, setBackToReview] = useState(false);

  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => {
      if (!user) return;
      supabase.from('businesses').select('id').eq('profile_id', user.id).single()
        .then(({ data }) => setBusinessId(data?.id ?? null));
    });
  }, []);

  // Step 1: the event
  const [title, setTitle] = useState('');
  const [eventLink, setEventLink] = useState('');
  const [description, setDescription] = useState('');
  const [dates, setDates] = useState<Date[]>([]);
  const [adding, setAdding] = useState(true);
  const defaultWhen = () => { const d = new Date(Date.now() + 86_400_000); d.setHours(20, 0, 0, 0); return d; };
  const [newWhen, setNewWhen] = useState<Date>(defaultWhen);
  const [ticketsPer, setTicketsPer] = useState<number>(2);
  const [hasCosts, setHasCosts] = useState<boolean | null>(null);
  const [costs, setCosts] = useState('');

  // Step 2: who
  // One or the other: median views (default) or follower count. The one not chosen
  // keeps its pick in case they switch back, but is never saved.
  const [criteria, setCriteria] = useState<'views' | 'followers'>('views');
  const [showMedianInfo, setShowMedianInfo] = useState(false);
  const [followingPick, setFollowingPick] = useState<number>(0);
  const minFollowing = criteria === 'followers' ? followingPick : 0;
  const [showMinPicker, setShowMinPicker] = useState(false);
  const [viewsPick, setViewsPick] = useState<number>(0);
  const minViews = criteria === 'views' ? viewsPick : 0;
  const [showViewsPicker, setShowViewsPicker] = useState(false);
  const [platform, setPlatform] = useState<PlatformChoice | null>(null);

  // Step 3: how
  const [approvalMode, setApprovalMode] = useState<'instant' | 'manual' | null>(null);
  const [codeMode, setCodeMode] = useState<'list' | 'shared'>('list');
  const [codeList, setCodeList] = useState('');
  const parsedCodes = parseCodes(codeList);
  const [sharedCode, setSharedCode] = useState('');
  const [sharedCount, setSharedCount] = useState(5);
  const [deadline, setDeadline] = useState<Date | null>(null);

  const [loading, setLoading] = useState(false);
  const sortedDates = [...dates].sort((a, b) => a.getTime() - b.getTime());
  const creatorCount = approvalMode === 'instant' ? (codeMode === 'list' ? parsedCodes.length : sharedCount) : null;

  // Legacy range fields, filled from the numeric minimum.
  const eligibleRanges = FOLLOWER_RANGES.filter(r => TIER_UPPER[r] > minFollowing);
  const platforms: ('tiktok' | 'instagram')[] = platform === 'tiktok' || platform === 'instagram' ? [platform] : ['tiktok', 'instagram'];

  function addDate() {
    // The picker's day and clock time, read as Chicago time.
    const d = chicagoOnDay(newWhen, newWhen.getHours(), newWhen.getMinutes());
    if (d.getTime() <= Date.now()) { Alert.alert('Pick a future date', 'That date and time has already passed.'); return; }
    if (dates.some(x => x.getTime() === d.getTime())) { Alert.alert('Already added', 'You already added that date.'); return; }
    setDates([...dates, d]);
    setNewWhen(defaultWhen()); setAdding(false);
  }

  function validateStep(s: number): string | null {
    if (s === 1) {
      if (!title.trim()) return 'Please enter an event name.';
      if (!eventLink.trim()) return 'Please add a link where creators can buy tickets.';
      if (!webLink(eventLink)) return 'That ticket link doesn\'t look right. It should look like yoursite.com/tickets.';
      if (!dates.length) return 'Add at least one date. Tap "Add date" after picking the day and time.';
      if (ticketsPer < 1) return 'Each creator needs at least 1 ticket.';
      if (hasCosts === null) return 'Tell creators whether they will have to pay for anything.';
      if (hasCosts && !costs.trim()) return 'Tell creators what they will pay for.';
    }
    if (s === 2) {
      if (!platform) return 'Choose which platform creators should post on.';
    }
    if (s === 3) {
      if (!approvalMode) return 'Choose how you want to pick creators.';
      if (approvalMode === 'instant') {
        if (codeMode === 'list' && !parsedCodes.length) return 'Add your codes, one per line.';
        if (codeMode === 'shared' && !sharedCode.trim()) return 'Add the code creators will use.';
      } else {
        if (!deadline) return 'Pick a deadline for creators to say they are interested.';
        if (sortedDates[0] && endOfDay(deadline) > sortedDates[0]) return 'The deadline has to be before your first event date.';
      }
    }
    return null;
  }

  function handleNext() {
    const err = validateStep(step);
    if (err) { Alert.alert('Required', err); return; }
    if (backToReview) { setBackToReview(false); setStep(4); return; }
    setStep(step + 1);
  }

  function handleBack() {
    if (step === 1) navigation.goBack();
    else setStep(step - 1);
  }

  function editStep(n: number) { setBackToReview(true); setStep(n); }

  async function handleCreate() {
    for (const s of [1, 2, 3]) {
      const err = validateStep(s);
      if (err) { Alert.alert('Required', err); setStep(s); return; }
    }
    if (!businessId) { Alert.alert('Error', 'Business profile not found.'); return; }

    setLoading(true);
    try {
      // A card must be on file before posting (charged monthly, only for live videos).
      let card = BILLING_ENABLED ? (await getBilling()).card : null;
      if (BILLING_ENABLED && !card) {
        const go = await new Promise<boolean>((resolve) => Alert.alert(
          'Add a payment method',
          `Your first video is free. After that, $${PRICE_PER_VIDEO} per video, only once it's live, billed monthly.`,
          [{ text: 'Not now', style: 'cancel', onPress: () => resolve(false) }, { text: 'Add card', onPress: () => resolve(true) }],
        ));
        if (go) card = await addCard();
        if (!card) { setLoading(false); return; }
      }
      const iso = sortedDates.map(d => d.toISOString());
      const { data: circuit, error } = await supabase.from('circuits').insert({
        business_id: businessId,
        title: title.trim(),
        event_link: webLink(eventLink),
        description,
        redemption_type: 'code',
        code_mode: approvalMode === 'instant' ? codeMode : null,
        approval_mode: approvalMode,
        request_deadline: approvalMode === 'manual' && deadline ? endOfDay(deadline).toISOString() : null,
        schedule_type: 'one_time',
        event_dates: iso,
        event_at: iso[iso.length - 1], // the last date: the event is over after it
        creator_costs: hasCosts ? costs.trim() : null,
        eligibility_min_followers: eligibleRanges.join(','),
        required_platform: platform,
        platform_followers: Object.fromEntries(platforms.map(p => [p, eligibleRanges])),
        max_redemptions: creatorCount,
        guest_count: ticketsPer - 1,
        min_followers: minFollowing,
        min_median_views: criteria === 'views' ? minViews : null, // 0 = any, still views-based
        starts_at: new Date().toISOString().split('T')[0],
        expires_at: null, // stays open until every spot is claimed or the business pauses it
        is_active: true,
      }).select().single();
      if (error) throw error;

      const codes = approvalMode === 'manual' ? [] : codeMode === 'shared' ? [sharedCode.trim()] : parsedCodes;
      const { error: codeErr } = codes.length
        ? await supabase.from('circuit_codes').insert(codes.map(code => ({ circuit_id: circuit.id, code })))
        : { error: null };
      if (codeErr) {
        await supabase.from('circuits').delete().eq('id', circuit.id);
        throw codeErr;
      }

      // Notify eligible creators server-side; push tokens never leave the server
      supabase.functions.invoke('notify-new-circuit', { body: { circuitId: circuit.id } });

      trackEvent('circuit_created', {
        circuit_id: circuit.id,
        flow: 'ticket',
        code_mode: codeMode,
        approval_mode: approvalMode,
        tickets_per_creator: ticketsPer,
        max_redemptions: creatorCount,
        date_count: iso.length,
        criteria,
        min_followers: minFollowing,
        min_median_views: minViews,
        required_platform: platform,
      });
      navigation.navigate('CircuitLive', { mode: approvalMode, tickets: ticketsPer, circuit });
    } catch (e: any) {
      Alert.alert('Error', e.message);
    } finally {
      setLoading(false);
    }
  }

  const STEPS = [
    'Tell creators about your event',
    'What type of creators do you want to work with?',
    'How do you want to choose who to work with?',
    'Review and publish',
  ];

  const radio = (on: boolean, label: string, sub: string, onPress: () => void) => (
    <TouchableOpacity style={[styles.modeCard, on && styles.modeCardOn]} onPress={onPress} activeOpacity={0.85}>
      <View style={[styles.radio, on && styles.radioOn]} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.modeTitle, on && { color: C.accent }]}>{label}</Text>
        {!!sub && <Text style={styles.modeSub}>{sub}</Text>}
      </View>
    </TouchableOpacity>
  );

  const reviewRow = (text: React.ReactNode, n: number) => (
    <View style={styles.reviewRow}>
      <Text style={styles.reviewText}>{text}</Text>
      <TouchableOpacity onPress={() => editStep(n)} hitSlop={10}><Text style={styles.editLink}>Edit</Text></TouchableOpacity>
    </View>
  );

  const reviewBy = deadline ? new Date(endOfDay(deadline).getTime() + 48 * 3_600_000) : null;
  const platformText = platform === 'tiktok' ? 'TikTok' : platform === 'instagram' ? 'Instagram'
    : platform === 'both' ? 'TikTok and Instagram' : 'TikTok or Instagram';
  const nextSteps = approvalMode === 'instant' ? [
    criteria === 'views' ? 'We notify eligible creators, starting with the highest median views.' : 'We notify eligible creators, starting with the largest accounts.',
    dates.length > 1 ? 'Creators claim a code and pick their date.' : 'Creators claim a code.',
    "After the event, they post and submit their video in the app. You'll see views as they come in.",
  ] : [
    'We notify every eligible creator.',
    `On ${deadline ? fmtDay(deadline) : 'your deadline'} you'll get the list of interested creators, with their stats.`,
    'You have 48 hours to pick creators and send their tickets.',
    'After the event, they post and submit their video in the app.',
  ];

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <View style={styles.header}>
          <TouchableOpacity onPress={handleBack} style={styles.backBtn}>
            <Icon name={step === 1 ? 'close' : 'back'} size={20} color={C.ink} />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Create your current</Text>
          <View style={{ width: 36 }} />
        </View>

        <View style={styles.stepIndicator}>
          {STEPS.map((_, i) => (
            <View key={i} style={styles.stepDotRow}>
              <View style={[styles.stepDot, step === i + 1 && styles.stepDotActive, step > i + 1 && styles.stepDotDone]} />
              {i < STEPS.length - 1 && <View style={[styles.stepLine, step > i + 1 && styles.stepLineDone]} />}
            </View>
          ))}
        </View>

        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <Text style={styles.stepLabel}>STEP {step} OF {STEPS.length}</Text>
          <Text style={[styles.pageTitle, { marginBottom: 20 }]}>{STEPS[step - 1]}</Text>

          {/* ── STEP 1: the event ── */}
          {step === 1 && (
            <>
              <Text style={styles.label}>Event name <Text style={styles.req}>*</Text></Text>
              <TextInput style={styles.input} value={title} onChangeText={t => setTitle(t.slice(0, 35))}
                placeholder="e.g. Summer Rooftop Launch Party" placeholderTextColor={C.muted2} autoCapitalize="words" maxLength={35} />

              <Text style={styles.label}>Ticket link <Text style={styles.req}>*</Text></Text>
              <Text style={styles.hint}>Your event or ticket page.</Text>
              <TextInput style={styles.input} value={eventLink} onChangeText={setEventLink} placeholder="https://..."
                placeholderTextColor={C.muted2} autoCapitalize="none" autoCorrect={false} keyboardType="url" />

              <Text style={styles.label}>Event description (optional)</Text>
              <TextInput style={[styles.input, styles.multiline]} value={description} onChangeText={setDescription}
                placeholder="Why will creators love attending your event?" placeholderTextColor={C.muted2} multiline numberOfLines={4} />

              <Text style={styles.label}>When is it? <Text style={styles.req}>*</Text></Text>
              {sortedDates.map(d => (
                <View key={d.getTime()} style={styles.dateRow}>
                  <Text style={styles.dateRowText}>{fmtDate(d)}</Text>
                  <TouchableOpacity onPress={() => setDates(dates.filter(x => x.getTime() !== d.getTime()))} hitSlop={10}>
                    <Icon name="close" size={16} color={C.muted} />
                  </TouchableOpacity>
                </View>
              ))}
              {adding ? (
                <View style={styles.dateEditor}>
                  {/* Apple's compact pickers can't take a font size, so they're scaled down to match our text. */}
                  <View style={styles.pickRow}>
                    <View style={styles.pickScale}>
                      <DateTimePicker value={newWhen} mode="date" display="compact" minimumDate={new Date()} accentColor={C.accent}
                        onChange={(_, d) => d && setNewWhen(w => { const n = new Date(w); n.setFullYear(d.getFullYear(), d.getMonth(), d.getDate()); return n; })} />
                      <DateTimePicker value={newWhen} mode="time" display="compact" minuteInterval={5} accentColor={C.accent}
                        onChange={(_, d) => d && setNewWhen(w => { const n = new Date(w); n.setHours(d.getHours(), d.getMinutes(), 0, 0); return n; })} />
                    </View>
                    <TouchableOpacity style={styles.smallBtn} onPress={addDate}><Text style={styles.smallBtnText}>Add</Text></TouchableOpacity>
                  </View>
                  {dates.length > 0 && (
                    <TouchableOpacity onPress={() => setAdding(false)} style={{ marginTop: 8 }}><Text style={styles.editLink}>Cancel</Text></TouchableOpacity>
                  )}
                </View>
              ) : dates.length < MAX_DATES ? (
                <TouchableOpacity onPress={() => setAdding(true)} style={{ paddingVertical: 10 }}>
                  <Text style={styles.editLink}>+ Add another date</Text>
                </TouchableOpacity>
              ) : null}
              {dates.length > 1 && <Text style={styles.hint}>Creators pick one date. Your spots are shared across all dates.</Text>}

              <Text style={[styles.label, styles.labelGap]}>What are you offering creators? <Text style={styles.req}>*</Text></Text>
              <View style={styles.stepper}>
                <Text style={styles.stepperValue}>{ticketsPer}</Text>
                <Text style={styles.stepperUnit}>{ticketsPer === 1 ? 'ticket' : 'tickets'} to the event</Text>
                <TouchableOpacity style={[styles.stepperBtn, ticketsPer <= 1 && { opacity: 0.4 }]} disabled={ticketsPer <= 1}
                  onPress={() => setTicketsPer(n => Math.max(1, n - 1))}><Text style={styles.stepperBtnText}>−</Text></TouchableOpacity>
                <TouchableOpacity style={[styles.stepperBtn, ticketsPer >= MAX_TICKETS && { opacity: 0.4 }]} disabled={ticketsPer >= MAX_TICKETS}
                  onPress={() => setTicketsPer(n => Math.min(MAX_TICKETS, n + 1))}><Text style={styles.stepperBtnText}>+</Text></TouchableOpacity>
              </View>
              <Text style={[styles.hint, { marginTop: 8 }]}>We recommend giving each creator at least 2 tickets so they can attend with a friend.</Text>

              <Text style={[styles.label, styles.labelGap]}>Will creators have to pay for anything? <Text style={styles.req}>*</Text></Text>
              <Text style={styles.hint}>For example, tipping staff.</Text>
              <View style={styles.modeCol}>
                {radio(hasCosts === false, 'No', '', () => setHasCosts(false))}
                {radio(hasCosts === true, 'Yes', '', () => setHasCosts(true))}
              </View>
              {hasCosts && (
                <TextInput style={[styles.input, { marginTop: 10 }]} value={costs} onChangeText={setCosts} maxLength={140}
                  placeholder="What is it? e.g. Tip for the bartender" placeholderTextColor={C.muted2} />
              )}
            </>
          )}

          {/* ── STEP 2: who ── */}
          {step === 2 && (
            <>
              {criteria === 'views' ? (
                <>
                  <Text style={styles.label}>Creators with median views of at least</Text>
                  <TouchableOpacity onPress={() => setShowMedianInfo(true)} style={styles.infoLink} hitSlop={{ top: 8, bottom: 8 }} accessibilityRole="button">
                    <Text style={styles.infoLinkText}>What are median views?</Text>
                    <Icon name="chevron-right" size={13} color={C.accent} />
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.picker} onPress={() => setShowViewsPicker(v => !v)}>
                    <Text style={styles.pickerValue}>{MIN_VIEW_OPTIONS.find(o => o.value === minViews)?.label}</Text>
                    <Icon name="chevron-down" size={18} color={C.inkSoft} />
                  </TouchableOpacity>
                  {showViewsPicker && (
                    <View style={[styles.pickerDropdown, { marginTop: -16, marginBottom: 20 }]}>
                      {MIN_VIEW_OPTIONS.map(opt => (
                        <TouchableOpacity key={opt.label} style={[styles.pickerOption, minViews === opt.value && styles.pickerOptionSelected]}
                          onPress={() => { setViewsPick(opt.value); setShowViewsPicker(false); }}>
                          <Text style={[styles.pickerOptionText, minViews === opt.value && styles.pickerOptionTextSelected]}>{opt.label}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                </>
              ) : (
                <>
                  <Text style={styles.label}>Creators with a following of at least</Text>
                  <TouchableOpacity style={styles.picker} onPress={() => setShowMinPicker(v => !v)}>
                    <Text style={styles.pickerValue}>{minFollowersLabel(minFollowing)}</Text>
                    <Icon name="chevron-down" size={18} color={C.inkSoft} />
                  </TouchableOpacity>
                  {showMinPicker && (
                    <View style={[styles.pickerDropdown, { marginTop: -16, marginBottom: 20 }]}>
                      {MIN_FOLLOWER_OPTIONS.map(opt => (
                        <TouchableOpacity key={opt.label} style={[styles.pickerOption, minFollowing === opt.value && styles.pickerOptionSelected]}
                          onPress={() => { setFollowingPick(opt.value); setShowMinPicker(false); }}>
                          <Text style={[styles.pickerOptionText, minFollowing === opt.value && styles.pickerOptionTextSelected]}>{opt.label}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                </>
              )}
              <TouchableOpacity style={styles.switchLink} hitSlop={{ top: 8, bottom: 8 }} accessibilityRole="button"
                onPress={() => { setCriteria(criteria === 'views' ? 'followers' : 'views'); setShowMinPicker(false); setShowViewsPicker(false); }}>
                <Text style={styles.infoLinkText}>{criteria === 'views' ? 'Or choose based on follower count' : 'Or choose based on median views'}</Text>
              </TouchableOpacity>
              <InfoModal
                visible={showMedianInfo}
                title="What are median views?"
                body={"Half of a creator's videos from the last 30 days got more views than this, and half got fewer.\n\nWe use this over followers because it gives you a better sense of how many views your video could get."}
                onClose={() => setShowMedianInfo(false)}
              />

              <View style={styles.costBox}>
                <Text style={styles.costNote}>Reminder: creators on Local Current are local to Chicago.</Text>
              </View>

              <Text style={[styles.label, styles.labelGap]}>Which platform do you want them to post on? <Text style={styles.req}>*</Text></Text>
              <View style={styles.chips}>
                {(['tiktok', 'instagram', 'either', 'both'] as const).map(p => (
                  <TouchableOpacity key={p} style={[styles.chip, platform === p && styles.chipSelected]} onPress={() => setPlatform(p)}>
                    <Text style={[styles.chipText, platform === p && styles.chipTextSelected]}>{PLATFORM_LABEL[p]}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              {platform === 'both' && (
                <Text style={[styles.hint, { marginTop: -12 }]}>Creators must meet your criteria on both accounts and post on both.</Text>
              )}
            </>
          )}

          {/* ── STEP 3: how ── */}
          {step === 3 && (
            <>
              <View style={styles.modeCol}>
                {radio(approvalMode === 'instant', 'Do it for me',
                  "I'll provide codes, then eligible creators can claim tickets right away on the event page.",
                  () => setApprovalMode('instant'))}
                {radio(approvalMode === 'manual', "I'll pick them",
                  "Eligible creators can say they're interested before a deadline, then I'll choose who gets tickets.",
                  () => setApprovalMode('manual'))}
              </View>

              {approvalMode === 'instant' && (
                <>
                  <Text style={[styles.hint, { marginTop: 12 }]}>
                    Creators at the higher end of your criteria see the event first, then it opens to the rest of your range.
                  </Text>
                  <View style={[styles.platformRow, { marginTop: 10 }]}>
                    {([['list', 'A code for each creator'], ['shared', 'One code for everyone']] as const).map(([val, label]) => (
                      <TouchableOpacity key={val} style={[styles.platformChip, codeMode === val && styles.chipSelected]} onPress={() => setCodeMode(val)}>
                        <Text style={[styles.chipText, { color: C.ink }, codeMode === val && styles.chipTextSelected]}>{label}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  {codeMode === 'list' ? (
                    <>
                      <Text style={[styles.label, { marginTop: 16 }]}>Please add your codes (one per line) <Text style={styles.req}>*</Text></Text>
                      <TextInput style={[styles.input, styles.multiline]} value={codeList} onChangeText={setCodeList}
                        placeholder={'LC-A1B2\nLC-C3D4'} placeholderTextColor={C.muted2} autoCapitalize="characters" autoCorrect={false} multiline />
                      <Text style={[styles.hint, { marginTop: -12 }]}>
                        Each code is for {ticketsPer} {ticketsPer === 1 ? 'ticket' : 'tickets'}. {parsedCodes.length} {parsedCodes.length === 1 ? 'code' : 'codes'} = {parsedCodes.length} {parsedCodes.length === 1 ? 'creator' : 'creators'}.
                      </Text>
                    </>
                  ) : (
                    <>
                      <Text style={[styles.label, { marginTop: 16 }]}>Your code <Text style={styles.req}>*</Text></Text>
                      <TextInput style={styles.input} value={sharedCode} onChangeText={setSharedCode} placeholder="e.g. LOCALCURRENT"
                        placeholderTextColor={C.muted2} autoCapitalize="characters" autoCorrect={false} />
                      <Text style={[styles.hint, { marginTop: -12 }]}>The code is for {ticketsPer} {ticketsPer === 1 ? 'ticket' : 'tickets'}.</Text>
                      <Text style={[styles.label, { marginTop: 12 }]}>How many creators can use it?</Text>
                      <View style={styles.stepper}>
                        <Text style={styles.stepperValue}>{sharedCount}</Text>
                        <Text style={styles.stepperUnit}>creators</Text>
                        <TouchableOpacity style={[styles.stepperBtn, sharedCount <= 1 && { opacity: 0.4 }]} disabled={sharedCount <= 1}
                          onPress={() => setSharedCount(n => Math.max(1, n - 1))}><Text style={styles.stepperBtnText}>−</Text></TouchableOpacity>
                        <TouchableOpacity style={[styles.stepperBtn, sharedCount >= MAX_CREATORS && { opacity: 0.4 }]} disabled={sharedCount >= MAX_CREATORS}
                          onPress={() => setSharedCount(n => Math.min(MAX_CREATORS, n + 1))}><Text style={styles.stepperBtnText}>+</Text></TouchableOpacity>
                      </View>
                    </>
                  )}
                </>
              )}

              {approvalMode === 'manual' && (
                <>
                  <Text style={[styles.label, styles.labelGap]}>What should the deadline be for creators to say they're interested? <Text style={styles.req}>*</Text></Text>
                  <DatePicker value={deadline} onChange={setDeadline} minDate={new Date(Date.now() + 86_400_000)} />
                  {deadline && <Text style={[styles.hint, { marginTop: 8 }]}>Closes {fmtDay(deadline)} at 11:59 PM.</Text>}
                  <Text style={[styles.hint, { marginTop: 8 }]}>
                    You'll then have 48 hours to review the list. You'll choose how many creators and how to send their tickets then.
                  </Text>
                </>
              )}
            </>
          )}

          {/* ── STEP 4: review ── */}
          {step === 4 && (
            <>
              {reviewRow(<><B>{title.trim()}</B>: {sortedDates.map(fmtDate).join(', ')}</>, 1)}
              {reviewRow(<>Each creator gets <B>{ticketsPer} {ticketsPer === 1 ? 'ticket' : 'tickets'}</B>. Creators pay for: <B>{hasCosts ? costs.trim() : 'nothing'}</B>.</>, 1)}
              {reviewRow(<>Creators with <B>{minViews ? `${kLabel(minViews)}+ median views` : minFollowing ? `${minFollowersLabel(minFollowing)} followers` : criteria === 'views' ? 'any number of views' : 'any size following'}</B>, posting on <B>{platformText}</B>.</>, 2)}
              {reviewRow(approvalMode === 'instant'
                ? <><B>We'll handle it:</B> {creatorCount} {creatorCount === 1 ? 'creator' : 'creators'} can claim right away with {codeMode === 'shared' ? <>your code <B>{sharedCode.trim()}</B></> : 'your codes'}.</>
                : <><B>You'll pick:</B> interest closes {deadline ? fmtDay(deadline) : ''}, and you pick by {reviewBy ? fmtDay(reviewBy) : ''}.</>, 3)}

              <View style={[styles.costBox, { marginTop: 16 }]}>
                <Text style={styles.costLine}>
                  {!BILLING_ENABLED ? 'Free during launch' : approvalMode === 'instant'
                    ? `Estimated cost: $${(creatorCount ?? 0) * PRICE_PER_VIDEO} (${creatorCount} ${creatorCount === 1 ? 'video' : 'videos'} × $${PRICE_PER_VIDEO})`
                    : `Estimated cost: $${PRICE_PER_VIDEO} per creator you choose`}
                </Text>
                <Text style={styles.costNote}>{BILLING_ENABLED ? 'Your first video is free.' : 'No card needed.'}</Text>
              </View>

              <Text style={[styles.label, styles.labelGap]}>Here's what happens next</Text>
              {nextSteps.map((t, i) => (
                <View key={i} style={styles.nextRow}>
                  <Text style={styles.nextNum}>{i + 1}</Text>
                  <Text style={styles.nextText}>{t}</Text>
                </View>
              ))}
              {BILLING_ENABLED && <View style={styles.nextRow}>
                <Icon name="ticket" size={14} color={C.accent} />
                <Text style={styles.nextText}>
                  Billing: your first video is free, then ${PRICE_PER_VIDEO} per video once it's live, billed monthly to your card. You can request a refund on any video in Settings, then Billing.
                </Text>
              </View>}

              <TouchableOpacity style={[styles.button, loading && styles.buttonDisabled]} onPress={handleCreate} disabled={loading}>
                <Icon name="sparkles" size={18} color="#fff" />
                <Text style={styles.buttonText}>{loading ? 'Publishing...' : 'Publish'}</Text>
              </TouchableOpacity>
            </>
          )}

          {step < 4 && (
            <TouchableOpacity style={styles.button} onPress={handleNext}>
              <Text style={styles.buttonText}>{backToReview ? 'Back to review' : 'Next'}</Text>
              <Icon name="arrow" size={16} color="#fff" />
            </TouchableOpacity>
          )}

          <View style={{ height: 40 }} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.paper },
  dateRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 13, borderRadius: R.md, borderWidth: 1.5, borderColor: C.line2, backgroundColor: C.card, marginBottom: 8 },
  dateRowText: { fontFamily: F.bodySemi, fontSize: 15, color: C.ink },
  pickRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  pickScale: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: -6, transform: [{ scale: 0.82 }], transformOrigin: 'left center' },
  dateEditor: { padding: 12, borderRadius: R.md, borderWidth: 1.5, borderColor: C.line2, backgroundColor: C.card, marginBottom: 8 },
  smallBtn: { backgroundColor: C.accent, borderRadius: R.btn, paddingVertical: 8, paddingHorizontal: 16 },
  smallBtnText: { fontFamily: F.bodySemi, color: '#fff', fontSize: 14 },
  editLink: { fontFamily: F.bodySemi, fontSize: 14, color: C.accent },
  reviewRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.line },
  reviewText: { flex: 1, fontFamily: F.body, fontSize: 14.5, color: C.inkSoft, lineHeight: 21 },
  nextRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start', marginBottom: 10 },
  nextNum: { fontFamily: F.mono, fontSize: 13, color: C.accent, width: 14 },
  nextText: { flex: 1, fontFamily: F.body, fontSize: 13.5, color: C.inkSoft, lineHeight: 19 },
  modeCol: { gap: 10, marginBottom: 4 },
  modeCard: { flexDirection: 'row', gap: 12, padding: 14, borderRadius: R.md, borderWidth: 1.5, borderColor: C.line2, backgroundColor: C.card },
  modeCardOn: { borderColor: C.accent, backgroundColor: C.accentTint },
  modeTitle: { fontFamily: F.bodySemi, fontSize: 15, color: C.ink },
  modeSub: { fontFamily: F.body, fontSize: 12.5, color: C.muted, lineHeight: 17, marginTop: 2 },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: C.line2, marginTop: 2 },
  radioOn: { borderColor: C.accent, backgroundColor: C.accent },

  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingVertical: 14,
    borderBottomWidth: 1, borderBottomColor: C.line,
    backgroundColor: C.card,
  },
  headerTitle: { fontFamily: F.display, fontWeight: '700', fontSize: 16, color: C.ink },
  backBtn: { width: 36, alignItems: 'flex-start' },

  stepIndicator: {
    flexDirection: 'row', alignItems: 'center',
    paddingVertical: 16, paddingHorizontal: 40,
    backgroundColor: C.card, borderBottomWidth: 1, borderBottomColor: C.line,
  },
  stepDotRow: { flexDirection: 'row', alignItems: 'center', flex: 1 },
  stepDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: C.line2 },
  stepDotActive: { backgroundColor: C.accent, width: 12, height: 12, borderRadius: 6 },
  stepDotDone: { backgroundColor: C.accentSoft },
  stepLine: { flex: 1, height: 2, backgroundColor: C.line2, marginHorizontal: 4 },
  stepLineDone: { backgroundColor: C.accentSoft },

  scroll: { padding: 24 },

  stepLabel: { fontFamily: F.mono, fontSize: 11, color: C.accent, letterSpacing: 1.2, marginBottom: 6 },
  pageTitle: { fontFamily: F.displayXBold, fontWeight: '800', fontSize: 24, letterSpacing: -0.4, color: C.ink, marginBottom: 4 },
  subtitle: { fontFamily: F.body, fontSize: 14, color: C.muted, marginBottom: 24 },

  labelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 20, marginBottom: 6 },
  label: { fontFamily: F.bodySemi, fontSize: 13, color: C.inkSoft, flex: 1, marginBottom: 7 },
  tipsBtn: { backgroundColor: C.accentTint, borderRadius: R.pill, paddingHorizontal: 10, paddingVertical: 3, borderWidth: 1, borderColor: C.accentSoft },
  tipsBtnText: { fontFamily: F.bodySemi, fontSize: 11, color: C.accent },
  hint: { fontFamily: F.body, fontSize: 12, color: C.muted2, marginBottom: 8 },
  costBox: { marginTop: 10, padding: 12, borderRadius: R.md, backgroundColor: C.accentTint },
  costLine: { fontFamily: F.bodySemi, fontSize: 14, color: C.ink },
  costNote: { fontFamily: F.body, fontSize: 12, color: C.inkSoft, marginTop: 2 },
  req: { color: C.accent },
  labelGap: { marginTop: 22 },
  infoLink: { flexDirection: 'row', alignItems: 'center', gap: 3, alignSelf: 'flex-start', marginBottom: 10 },
  infoLinkText: { fontFamily: F.bodySemi, fontSize: 13, color: C.accent },
  switchLink: { alignSelf: 'flex-start', marginTop: -6, marginBottom: 22 },
  platformLink: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: -6 },
  platformLinkText: { fontFamily: F.bodyMedium, fontSize: 13, color: C.accent },
  platformCard: {
    marginTop: -8, padding: 14, borderRadius: R.md, backgroundColor: C.card,
    borderWidth: 1.5, borderColor: C.line2, gap: 10,
  },
  platformHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  platformTitle: { fontFamily: F.bodySemi, fontSize: 13, color: C.ink },
  platformEither: { fontFamily: F.body, fontSize: 12.5, color: C.muted2 },
  platformEitherOn: { color: C.accent },
  platformRow: { flexDirection: 'row', gap: 10 },
  platformChip: {
    flex: 1, alignItems: 'center', paddingVertical: 11, borderRadius: R.pill,
    borderWidth: 1.5, borderColor: C.line2, backgroundColor: C.card,
  },
  platformNote: { fontFamily: F.body, fontSize: 11.5, color: C.muted, lineHeight: 16 },
  stepper: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    borderWidth: 1.5, borderColor: C.line2, borderRadius: R.md, backgroundColor: C.card,
    paddingLeft: 16, paddingRight: 6, paddingVertical: 6,
  },
  stepperValue: { fontFamily: F.body, fontSize: 15, color: C.ink, flex: 1 },
  stepperUnit: { fontFamily: F.body, fontSize: 13, color: C.muted, marginRight: 4 },
  stepperBtn: {
    width: 34, height: 34, borderRadius: 8, alignItems: 'center', justifyContent: 'center',
    backgroundColor: C.paper, borderWidth: 1, borderColor: C.line,
  },
  stepperBtnText: { fontFamily: F.body, fontSize: 17, color: C.ink },
  summary: { fontFamily: F.body, fontSize: 12.5, color: C.muted, marginTop: 8, marginBottom: 4 },
  input: {
    fontFamily: F.body, borderWidth: 1.5, borderColor: C.line2, borderRadius: R.md,
    padding: 13, fontSize: 15, color: C.ink, backgroundColor: C.card,
    marginBottom: 20,
  },
  multiline: { height: 110, textAlignVertical: 'top' },


  picker: {
    borderWidth: 1.5, borderColor: C.line2, borderRadius: R.md, backgroundColor: C.card,
    padding: 13, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    marginBottom: 20,
  },
  pickerValue: { fontFamily: F.body, fontSize: 15, color: C.ink },
  pickerPlaceholder: { fontFamily: F.body, fontSize: 15, color: C.muted2 },
  pickerDropdown: { borderWidth: 1.5, borderColor: C.line2, borderRadius: R.md, marginTop: 4, overflow: 'hidden', backgroundColor: C.card },
  pickerOption: { padding: 14, borderBottomWidth: 1, borderBottomColor: C.line },
  pickerOptionSelected: { backgroundColor: C.accentTint },
  pickerOptionText: { fontFamily: F.body, fontSize: 15, color: C.inkSoft },
  pickerOptionTextSelected: { fontFamily: F.bodySemi, color: C.accent },

  redemptionOptions: { gap: 8 },
  redemptionOption: { padding: 14, borderRadius: R.md, borderWidth: 1.5, borderColor: C.line2, backgroundColor: C.card },
  redemptionOptionSelected: { borderColor: C.accent, backgroundColor: C.accentTint },
  redemptionOptionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  redemptionOptionLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  redemptionOptionText: { fontFamily: F.bodyMedium, fontSize: 14, color: C.muted },
  redemptionOptionTextSelected: { fontFamily: F.bodySemi, color: C.accent },
  infoIcon: {
    width: 20, height: 20, borderRadius: 10, borderWidth: 1.5,
    borderColor: C.muted2, alignItems: 'center', justifyContent: 'center',
  },
  infoIconText: { fontFamily: F.mono, fontSize: 11, color: C.muted2, fontStyle: 'italic' },

  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 20 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: R.pill, borderWidth: 1.5, borderColor: C.line2, backgroundColor: C.card },
  chipSelected: { backgroundColor: C.accent, borderColor: C.accent },
  chipActive: { borderWidth: 2, borderColor: C.ink },
  chipText: { fontFamily: F.bodyMedium, fontSize: 13, color: C.muted },
  chipTextSelected: { fontFamily: F.bodySemi, color: '#fff' },

  visitOptions: { gap: 8 },
  visitOption: { padding: 14, borderRadius: R.md, borderWidth: 1.5, borderColor: C.line2, backgroundColor: C.card },
  visitOptionSelected: { borderColor: C.accent, backgroundColor: C.accentTint },
  visitOptionText: { fontFamily: F.bodyMedium, fontSize: 14, color: C.muted, lineHeight: 20 },
  visitOptionTextSelected: { fontFamily: F.bodySemi, color: C.accent },

  dateInputMonth: { width: 64, textAlign: 'center' },
  dateInputDay: { width: 64, textAlign: 'center' },
  dateInputYear: { flex: 1, textAlign: 'center' },

  button: {
    backgroundColor: C.accent, borderRadius: R.btn, padding: 16,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 8, marginTop: 32, ...(S.button as any),
  },
  buttonDisabled: { opacity: 0.6, shadowOpacity: 0 },
  buttonText: { fontFamily: F.display, fontWeight: '700', color: '#fff', fontSize: 16 },
  commitmentBox: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 12,
    backgroundColor: C.accentTint, borderRadius: R.md, padding: 14,
    borderWidth: 1, borderColor: C.accentSoft, marginBottom: 18,
  },
  commitmentBoxChecked: { borderColor: C.accent },
  commitmentText: { fontFamily: F.body, fontSize: 13, color: C.accent, flex: 1, lineHeight: 19 },
  checkbox: {
    width: 22, height: 22, borderRadius: 5, borderWidth: 1.5, borderColor: C.line2,
    backgroundColor: C.card, alignItems: 'center', justifyContent: 'center', marginTop: 1, flexShrink: 0,
  },
  checkboxChecked: { backgroundColor: C.accent, borderColor: C.accent },
  checkmark: { color: '#fff', fontSize: 13, fontWeight: '700' },
  checkLabel: { fontFamily: F.body, fontSize: 13, color: C.inkSoft, flex: 1, lineHeight: 19 },
} as any);
