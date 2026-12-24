// Password reset by emailed 6-digit code.
//
// The code is checked on a separate, unsaved connection. Checking it on the main
// one would sign the person in and close the screen before the new password is saved.

import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { supabase } from './supabase';

export async function sendResetCode(email: string) {
  const { error } = await supabase.auth.resetPasswordForEmail(email);
  if (error) throw error;
}

export function createResetClient(): SupabaseClient {
  return createClient(process.env.EXPO_PUBLIC_SUPABASE_URL ?? '', process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'lc-password-reset' },
  });
}
