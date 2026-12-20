// billing: business card on file + refund requests + admin refund decisions.
//
// POST (signed-in) { action }:
//   setup          -> { url }  Stripe Checkout (setup mode) to save a card
//   status         -> { card, charges }   (also refreshes the saved card from Stripe)
//   request_refund { charge_id, reason }  (business owner)
//   decide_refund  { charge_id, approve } (admin only; approve refunds $20 in Stripe)
// GET ?done=1|0  -> 302 back into the app after Checkout.
//
// Secrets: STRIPE_SECRET_KEY

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const FN_URL = `${Deno.env.get('SUPABASE_URL')}/functions/v1/billing`;
const APP_LINK = 'localcurrent://billing';

export async function stripe(path: string, params?: Record<string, string>, method = 'POST') {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${Deno.env.get('STRIPE_SECRET_KEY')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: method === 'GET' ? undefined : new URLSearchParams(params ?? {}),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? `Stripe ${path} failed`);
  return body;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method === 'GET') {
    const done = new URL(req.url).searchParams.get('done') === '1';
    return Response.redirect(`${APP_LINK}?status=${done ? 'ok' : 'cancel'}`, 302);
  }

  try {
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: auth } = await db.auth.getUser(jwt);
    const user = auth?.user;
    if (!user) return json({ error: 'Sign in required' }, 401);

    const { action, charge_id, reason, approve } = await req.json();

    if (action === 'decide_refund') {
      const userDb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: `Bearer ${jwt}` } },
      });
      const { data: admin } = await userDb.rpc('is_admin');
      if (!admin) return json({ error: 'Not allowed' }, 403);
      const { data: ch } = await db.from('billing_charges').select('*').eq('id', charge_id).single();
      if (!ch || !ch.refund_requested_at || ch.refund_decision) return json({ error: 'No open request' }, 400);
      let status = ch.status;
      if (approve) {
        if (ch.status === 'paid' && ch.stripe_invoice_id) {
          const inv = await stripe(`invoices/${ch.stripe_invoice_id}?expand[]=payments`, undefined, 'GET');
          const pi = inv.payment_intent ?? inv.payments?.data?.[0]?.payment?.payment_intent;
          if (!pi) return json({ error: 'Could not find the payment for this invoice' }, 400);
          await stripe('refunds', { payment_intent: typeof pi === 'string' ? pi : pi.id, amount: String(ch.amount_cents) });
          status = 'refunded';
        } else if (ch.status === 'pending') {
          status = 'waived'; // not billed yet: just drop it from next month's invoice
        }
      }
      await db.from('billing_charges').update({
        refund_decision: approve ? 'approved' : 'denied',
        refund_decided_at: new Date().toISOString(),
        status,
      }).eq('id', charge_id);
      return json({ ok: true, status });
    }

    const { data: biz } = await db.from('businesses')
      .select('id, business_name, stripe_customer_id, card_brand, card_last4')
      .eq('profile_id', user.id).single();
    if (!biz) return json({ error: 'Business account required' }, 403);

    if (action === 'setup') {
      let customer = biz.stripe_customer_id;
      if (!customer) {
        const c = await stripe('customers', {
          email: user.email ?? '',
          name: biz.business_name ?? '',
          'metadata[business_id]': biz.id,
        });
        customer = c.id;
        await db.from('businesses').update({ stripe_customer_id: customer }).eq('id', biz.id);
      }
      const session = await stripe('checkout/sessions', {
        mode: 'setup',
        customer,
        currency: 'usd',
        'allowed_payment_method_types[0]': 'card',
        success_url: `${FN_URL}?done=1`,
        cancel_url: `${FN_URL}?done=0`,
      });
      return json({ url: session.url });
    }

    if (action === 'status') {
      let card = biz.card_last4 ? { brand: biz.card_brand, last4: biz.card_last4 } : null;
      if (biz.stripe_customer_id) {
        const pms = await stripe(`payment_methods?customer=${biz.stripe_customer_id}&type=card&limit=1`, undefined, 'GET');
        const pm = pms.data?.[0];
        if (pm) {
          card = { brand: pm.card.brand, last4: pm.card.last4 };
          if (pm.card.last4 !== biz.card_last4) {
            await stripe(`customers/${biz.stripe_customer_id}`, { 'invoice_settings[default_payment_method]': pm.id });
            await db.from('businesses').update({ card_brand: pm.card.brand, card_last4: pm.card.last4 }).eq('id', biz.id);
          }
        }
      }
      const { data: charges } = await db.from('billing_charges')
        .select('id, amount_cents, is_free, status, created_at, refund_requested_at, refund_decision, redemptions(circuits(title), creators(instagram_handle, tiktok_handle))')
        .eq('business_id', biz.id).order('created_at', { ascending: false }).limit(100);
      return json({ card, charges: charges ?? [] });
    }

    if (action === 'request_refund') {
      const text = typeof reason === 'string' ? reason.trim().slice(0, 1000) : '';
      if (!text) return json({ error: 'Please add a reason' }, 400);
      const { data: ch } = await db.from('billing_charges').select('id, business_id, is_free, refund_requested_at')
        .eq('id', charge_id).single();
      if (!ch || ch.business_id !== biz.id) return json({ error: 'Not found' }, 404);
      if (ch.is_free) return json({ error: 'This video was free' }, 400);
      if (ch.refund_requested_at) return json({ error: 'Already requested' }, 400);
      await db.from('billing_charges').update({ refund_reason: text, refund_requested_at: new Date().toISOString() }).eq('id', ch.id);
      return json({ ok: true });
    }

    return json({ error: 'Unknown action' }, 400);
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
