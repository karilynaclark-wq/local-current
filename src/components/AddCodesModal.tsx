// Add ticket codes to an event that gives each creator their own code. Each new
// code opens one more spot (and reopens the event if it was closed).

import React, { useEffect, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, Modal, TextInput, ScrollView,
  KeyboardAvoidingView, Platform, Alert,
} from 'react-native';
import { supabase } from '../lib/supabase';
import { trackEvent } from '../lib/analytics';
import { C, F, R, S } from '../theme';

export default function AddCodesModal({ visible, circuitId, released, onClose, onAdded }: {
  visible: boolean;
  circuitId: string;
  /** Spots closed because a creator released their tickets. */
  released: number;
  onClose: () => void;
  onAdded: () => void;
}) {
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const codes = [...new Set(text.split(/[\n,]+/).map(c => c.trim()).filter(Boolean))];

  useEffect(() => { if (visible) setText(''); }, [visible]);

  async function save() {
    if (!codes.length) { Alert.alert('Add a code', 'Type at least one new code.'); return; }
    setSaving(true);
    const { data, error } = await supabase.rpc('add_ticket_codes', { p_circuit_id: circuitId, p_codes: codes });
    setSaving(false);
    if (error) { Alert.alert('Could not add codes', error.message); return; }
    trackEvent('codes_added', { circuit_id: circuitId, count: data });
    onClose();
    onAdded();
    Alert.alert('Codes added', `${data} more creator${data === 1 ? '' : 's'} can now claim tickets.`);
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <View style={st.overlay}>
          <View style={st.sheet}>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 28 }}>
              <Text style={st.title}>Add codes</Text>
              <Text style={st.sub}>
                {released > 0
                  ? `${released} creator${released === 1 ? '' : 's'} released their tickets. The old code${released === 1 ? '' : 's'} may already be used, so add a new one for each spot you want to open again.`
                  : 'Each new code lets one more creator claim tickets.'}
              </Text>
              <TextInput style={st.input} value={text} onChangeText={setText} placeholder="One code per line"
                placeholderTextColor={C.muted2} multiline autoCapitalize="none" autoCorrect={false} />
              <TouchableOpacity style={[st.submit, saving && { opacity: 0.6 }]} onPress={save} disabled={saving}>
                <Text style={st.submitText}>{saving ? 'Adding…' : codes.length ? `Add ${codes.length} code${codes.length === 1 ? '' : 's'}` : 'Add codes'}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={st.cancel} onPress={onClose}>
                <Text style={st.cancelText}>Cancel</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const st = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(36,29,23,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: C.card, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingVertical: 28, paddingBottom: 40, maxHeight: '90%' },
  title: { fontFamily: F.displayXBold, fontWeight: '800', fontSize: 20, color: C.ink, marginBottom: 6 },
  sub: { fontFamily: F.body, fontSize: 14, lineHeight: 20, color: C.muted, marginBottom: 16 },
  input: { fontFamily: F.body, borderWidth: 1.5, borderColor: C.line2, borderRadius: R.md, padding: 13, fontSize: 15, color: C.ink, backgroundColor: C.paper, textAlignVertical: 'top', minHeight: 110 },
  submit: { backgroundColor: C.accent, borderRadius: R.btn, padding: 15, alignItems: 'center', marginTop: 16, ...(S.button as any) },
  submitText: { fontFamily: F.display, fontWeight: '700', fontSize: 16, color: '#fff' },
  cancel: { alignItems: 'center', padding: 14 },
  cancelText: { fontFamily: F.bodySemi, fontSize: 14, color: C.muted },
});
