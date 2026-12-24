// Reset password: enter the 6-digit code we emailed and choose a new password.
// Opened from "Forgot password?" on Sign in, and from Settings (inApp).

import React, { useRef, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet,
  SafeAreaView, KeyboardAvoidingView, Platform, ScrollView, Alert,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import * as Haptics from 'expo-haptics';
import { SupabaseClient } from '@supabase/supabase-js';
import { signIn } from '../../lib/auth';
import { createResetClient, sendResetCode } from '../../lib/passwordReset';
import { trackEvent } from '../../lib/analytics';
import { C, F, R, S } from '../../theme';
import { Icon } from '../../components/Icon';

export default function ResetPasswordScreen() {
  const navigation = useNavigation<any>();
  const { email, inApp } = useRoute<any>().params as { email: string; inApp?: boolean };
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const client = useRef<SupabaseClient | null>(null);
  // A code works once. Remember it passed, so a rejected password can be retried.
  const verified = useRef(false);

  async function save() {
    const token = code.replace(/\D/g, '');
    if (!verified.current && token.length < 6) { Alert.alert('Enter the code', 'Type the 6-digit code from your email.'); return; }
    if (password.length < 8) { Alert.alert('Password too short', 'Password must be at least 8 characters.'); return; }
    if (password !== confirmPassword) { Alert.alert("Passwords don't match", 'Please type the same password in both boxes.'); return; }
    setLoading(true);
    try {
      if (!client.current) client.current = createResetClient();
      const reset = client.current;
      if (!verified.current) {
        const { error } = await reset.auth.verifyOtp({ email, token, type: 'recovery' });
        if (error) {
          const offline = error.name === 'AuthRetryableFetchError';
          Alert.alert(offline ? 'Something went wrong' : "That code didn't work", offline ? 'Please check your connection and try again.' : 'Check the code or tap "Send a new code".');
          return;
        }
        verified.current = true;
      }
      const { error } = await reset.auth.updateUser({ password });
      // Choosing the current password again is fine: it works, so just log them in.
      if (error && error.code !== 'same_password') { Alert.alert('Could not save password', error.message); return; }
      trackEvent('password_reset');
      if (inApp) navigation.goBack();
      try {
        // Changing a password logs out other sessions, so log in again with the new one.
        await signIn(email, password);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        Alert.alert('Password updated', "You're logged in with your new password.");
      } catch {
        Alert.alert('Password updated', 'Please log in with your new password.');
        if (!inApp) navigation.goBack();
      }
      reset.auth.signOut({ scope: 'local' }).catch(() => {});
    } catch {
      Alert.alert('Something went wrong', 'Please check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }

  async function resend() {
    setResending(true);
    try {
      await sendResetCode(email);
      verified.current = false;
      setCode('');
      Alert.alert('Code sent', `We sent a new code to ${email}.`);
    } catch (e: any) {
      Alert.alert('Could not send', e.message);
    } finally {
      setResending(false);
    }
  }

  return (
    <SafeAreaView style={st.container}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={st.inner} keyboardShouldPersistTaps="handled">
          <TouchableOpacity onPress={() => navigation.goBack()} style={st.back} accessibilityLabel="Back" accessibilityRole="button">
            <Icon name="back" size={20} color={C.accent} />
          </TouchableOpacity>
          <Text style={st.title}>Reset your password</Text>
          <Text style={st.sub}>If <Text style={st.bold}>{email}</Text> has an account, we sent it a 6-digit code. Enter it below and choose a new password.</Text>

          <Text style={st.label}>Code</Text>
          <TextInput
            style={[st.input, st.code]}
            value={code}
            onChangeText={setCode}
            placeholder="123456"
            placeholderTextColor={C.muted2}
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete="one-time-code"
            maxLength={6}
            autoFocus
          />
          <Text style={st.label}>New password</Text>
          <TextInput style={st.input} value={password} onChangeText={setPassword} placeholder="Min. 8 characters" placeholderTextColor={C.muted2} secureTextEntry textContentType="newPassword" />
          <Text style={st.label}>Confirm new password</Text>
          <TextInput style={st.input} value={confirmPassword} onChangeText={setConfirmPassword} placeholder="Type it again" placeholderTextColor={C.muted2} secureTextEntry textContentType="newPassword" />

          <TouchableOpacity style={[st.button, loading && { opacity: 0.6 }]} onPress={save} disabled={loading} accessibilityRole="button">
            <Text style={st.buttonText}>{loading ? 'Saving…' : 'Save new password'}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={resend} disabled={resending || loading} style={st.resend}>
            <Text style={st.resendText}>{resending ? 'Sending…' : 'Send a new code'}</Text>
          </TouchableOpacity>
          <Text style={st.fine}>Can't find it? Check your spam folder.</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.paper },
  inner: { padding: 28, paddingTop: 16 },
  back: { paddingVertical: 8, marginBottom: 16, alignSelf: 'flex-start' },
  title: { fontFamily: F.displayXBold, fontWeight: '800', fontSize: 28, letterSpacing: -0.5, color: C.ink, marginBottom: 10 },
  sub: { fontFamily: F.body, fontSize: 15, lineHeight: 22, color: C.inkSoft, marginBottom: 8 },
  bold: { fontFamily: F.bodySemi, color: C.ink },
  label: { fontFamily: F.bodySemi, fontSize: 13, color: C.inkSoft, marginTop: 14, marginBottom: 8 },
  input: {
    fontFamily: F.body, borderWidth: 1.5, borderColor: C.line2, borderRadius: R.md,
    padding: 14, fontSize: 15, color: C.ink, backgroundColor: C.card,
  },
  code: { fontFamily: F.display, fontSize: 28, letterSpacing: 8, textAlign: 'center' },
  button: { backgroundColor: C.accent, borderRadius: R.btn, padding: 16, alignItems: 'center', marginTop: 24, ...(S.button as any) },
  buttonText: { fontFamily: F.display, fontWeight: '700', fontSize: 16, color: '#fff' },
  resend: { alignItems: 'center', padding: 16 },
  resendText: { fontFamily: F.bodySemi, fontSize: 14, color: C.accent },
  fine: { fontFamily: F.body, fontSize: 12.5, color: C.muted2, textAlign: 'center' },
} as any);
