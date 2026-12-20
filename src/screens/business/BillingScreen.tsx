import React, { useCallback, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView, ScrollView,
  ActivityIndicator, Alert, Modal, TextInput,
} from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { C, F, R } from '../../theme';
import { Icon } from '../../components/Icon';
import { addCard, getBilling, requestRefund, Card, Charge, PRICE_PER_VIDEO } from '../../lib/billing';

const STATUS: Record<Charge['status'], string> = {
  pending: 'Next bill',
  invoiced: 'Billed',
  paid: 'Paid',
  failed: 'Payment failed',
  refunded: 'Refunded',
  waived: 'Free',
};

const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

export default function BillingScreen() {
  const navigation = useNavigation<any>();
  const [card, setCard] = useState<Card>(null);
  const [charges, setCharges] = useState<Charge[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [refundFor, setRefundFor] = useState<Charge | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    try {
      const b = await getBilling();
      setCard(b.card);
      setCharges(b.charges);
    } catch (e: any) {
      Alert.alert('Could not load billing', e.message);
    } finally {
      setLoading(false);
    }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function onCard() {
    setBusy(true);
    try {
      const c = await addCard();
      if (c) setCard(c);
    } catch (e: any) {
      Alert.alert('Could not save card', e.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitRefund() {
    if (!refundFor || !reason.trim()) return;
    setBusy(true);
    try {
      await requestRefund(refundFor.id, reason.trim());
      setRefundFor(null);
      setReason('');
      Alert.alert('Request sent', "We'll review it and let you know.");
      load();
    } catch (e: any) {
      Alert.alert('Could not send request', e.message);
    } finally {
      setBusy(false);
    }
  }

  const nextBill = charges.filter((c) => c.status === 'pending' && !c.refund_decision)
    .reduce((s, c) => s + c.amount_cents, 0);

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity style={styles.backBtn} onPress={() => navigation.goBack()}>
          <Icon name="back" size={22} color={C.ink} />
        </TouchableOpacity>
        <Text style={styles.title}>Billing</Text>
        <View style={{ width: 36 }} />
      </View>

      {loading ? <ActivityIndicator style={{ marginTop: 40 }} color={C.accent} /> : (
        <ScrollView contentContainerStyle={styles.scroll}>
          <View style={styles.card}>
            <Text style={styles.label}>How billing works</Text>
            <Text style={styles.body}>
              Your first video is free. After that, ${PRICE_PER_VIDEO} per video. You're only charged for videos that go live, billed monthly.
            </Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.label}>Payment method</Text>
            <Text style={styles.body}>
              {card ? `${card.brand.toUpperCase()} •••• ${card.last4}` : 'No card on file'}
            </Text>
            <TouchableOpacity style={styles.btn} onPress={onCard} disabled={busy}>
              {busy ? <ActivityIndicator color="#fff" /> :
                <Text style={styles.btnText}>{card ? 'Change card' : 'Add a card'}</Text>}
            </TouchableOpacity>
          </View>

          <View style={styles.card}>
            <Text style={styles.label}>Next bill</Text>
            <Text style={styles.big}>{money(nextBill)}</Text>
            <Text style={styles.note}>Charged on the 1st of next month.</Text>
          </View>

          <Text style={styles.section}>Videos</Text>
          {charges.length === 0 && <Text style={styles.note}>No live videos yet.</Text>}
          {charges.map((c) => {
            const handle = c.redemptions?.creators?.instagram_handle || c.redemptions?.creators?.tiktok_handle;
            const canRefund = !c.is_free && !c.refund_requested_at && ['pending', 'invoiced', 'paid'].includes(c.status);
            return (
              <View key={c.id} style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowTitle}>{c.redemptions?.circuits?.title ?? 'Event'}</Text>
                  <Text style={styles.note}>
                    {handle ? `@${handle} · ` : ''}{new Date(c.created_at).toLocaleDateString()} · {STATUS[c.status]}
                  </Text>
                  {c.refund_requested_at && (
                    <Text style={styles.note}>
                      Refund {c.refund_decision === 'approved' ? 'approved' : c.refund_decision === 'denied' ? 'declined' : 'requested'}
                    </Text>
                  )}
                  {canRefund && (
                    <TouchableOpacity onPress={() => setRefundFor(c)}>
                      <Text style={styles.link}>Request a refund</Text>
                    </TouchableOpacity>
                  )}
                </View>
                <Text style={styles.amount}>{c.is_free ? 'Free' : money(c.amount_cents)}</Text>
              </View>
            );
          })}
        </ScrollView>
      )}

      <Modal visible={!!refundFor} transparent animationType="fade" onRequestClose={() => setRefundFor(null)}>
        <View style={styles.overlay}>
          <View style={styles.modal}>
            <Text style={styles.label}>Request a refund</Text>
            <Text style={styles.note}>
              Refunds aren't guaranteed. We'll review your request.
            </Text>
            <TextInput
              style={styles.input}
              placeholder="What happened?"
              placeholderTextColor={C.muted2}
              value={reason}
              onChangeText={setReason}
              multiline
              maxLength={1000}
            />
            <TouchableOpacity style={[styles.btn, !reason.trim() && { opacity: 0.5 }]} onPress={submitRefund} disabled={busy || !reason.trim()}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnText}>Send request</Text>}
            </TouchableOpacity>
            <TouchableOpacity onPress={() => { setRefundFor(null); setReason(''); }} style={{ alignItems: 'center', marginTop: 12 }}>
              <Text style={styles.link}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.paper },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 12 },
  backBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  title: { fontFamily: F.display, fontSize: 20, color: C.ink },
  scroll: { padding: 16, paddingBottom: 48 },
  card: { backgroundColor: C.card, borderRadius: R.md, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: C.line },
  label: { fontFamily: F.bodyBold, fontSize: 15, color: C.ink, marginBottom: 4 },
  body: { fontFamily: F.body, fontSize: 14, color: C.inkSoft, lineHeight: 20 },
  big: { fontFamily: F.display, fontSize: 28, color: C.ink },
  note: { fontFamily: F.body, fontSize: 12, color: C.muted, marginTop: 2 },
  btn: { marginTop: 12, backgroundColor: C.accent, borderRadius: R.btn, paddingVertical: 12, alignItems: 'center' },
  btnText: { fontFamily: F.bodySemi, fontSize: 15, color: '#fff' },
  section: { fontFamily: F.bodyBold, fontSize: 13, color: C.muted, textTransform: 'uppercase', marginTop: 12, marginBottom: 8 },
  row: { flexDirection: 'row', backgroundColor: C.card, borderRadius: R.md, padding: 14, marginBottom: 8, borderWidth: 1, borderColor: C.line },
  rowTitle: { fontFamily: F.bodySemi, fontSize: 14, color: C.ink },
  amount: { fontFamily: F.bodySemi, fontSize: 14, color: C.ink, marginLeft: 12 },
  link: { fontFamily: F.bodySemi, fontSize: 13, color: C.accent, marginTop: 6 },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: 24 },
  modal: { backgroundColor: C.card, borderRadius: R.lg, padding: 20 },
  input: { marginTop: 12, minHeight: 90, borderWidth: 1, borderColor: C.line2, borderRadius: R.sm, padding: 12, fontFamily: F.body, fontSize: 14, color: C.ink, textAlignVertical: 'top' },
});
