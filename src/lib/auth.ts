import { supabase } from './supabase';
import { UserRole } from '../types';
import { resetAnalytics } from './analytics';

export async function signUp(email: string, password: string, fullName: string, role: UserRole) {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { data: { full_name: fullName, role } },
  });
  if (error) throw error;
  return data;
}

/**
 * Create the signed-in person's profile row if it's missing.
 * Plain insert, not upsert: clients can't read profiles.email, so an upsert is refused.
 */
export async function ensureProfile() {
  const { data: { session } } = await supabase.auth.getSession();
  const user = session?.user;
  if (!user) throw new Error('Please sign in again.');
  const role = user.user_metadata?.role;
  if (role !== 'business' && role !== 'creator') throw new Error('This account has no role.');
  const { error } = await supabase.from('profiles').insert({
    id: user.id, email: user.email ?? '', full_name: user.user_metadata?.full_name ?? '', role,
  });
  if (error && error.code !== '23505') throw error; // 23505: it already exists
}

export async function signIn(email: string, password: string) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

export async function signOut() {
  resetAnalytics();
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

export async function getProfile(userId: string) {
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .single();
  if (error) throw error;
  return data;
}
