import * as WebBrowser from 'expo-web-browser';
import { supabase } from './supabase';

export const PRICE_PER_VIDEO = 25;

// Off = free during launch: no card step, no prices, no Billing row.
// Before turning on: re-enable the billing-monthly cron and the priced create_billing_charge trigger.
export const BILLING_ENABLED: boolean = false;

export type Card = { brand: string; last4: string } | null;
export type Charge = {
  id: string;
  amount_cents: number;
  is_free: boolean;
  status: 'pending' | 'invoiced' | 'paid' | 'failed' | 'refunded' | 'waived';
  created_at: string;
  refund_requested_at: string | null;
  refund_decision: 'approved' | 'denied' | null;
  redemptions?: { circuits?: { title?: string }; creators?: { instagram_handle?: string; tiktok_handle?: string } };
};

async function call(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke('billing', { body });
  if (error) {
    let msg = error.message;
    try { msg = (await (error as any).context.json()).error ?? msg; } catch {}
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

export async function getBilling(): Promise<{ card: Card; charges: Charge[] }> {
  return call({ action: 'status' });
}

/** Opens Stripe to save a card. Resolves with the saved card (or null if cancelled). */
export async function addCard(): Promise<Card> {
  const { url } = await call({ action: 'setup' });
  await WebBrowser.openAuthSessionAsync(url, 'localcurrent://billing');
  return (await getBilling()).card;
}

export async function requestRefund(chargeId: string, reason: string) {
  return call({ action: 'request_refund', charge_id: chargeId, reason });
}

export async function decideRefund(chargeId: string, approve: boolean) {
  return call({ action: 'decide_refund', charge_id: chargeId, approve });
}
