// billing-monthly: run by cron on the 1st. For each business with pending charges,
// one Stripe invoice (one line per live video), charged to the saved card.
// Also re-checks earlier invoices and marks them paid / failed.
// Protected by the CRON_SECRET header, like the other cron functions.
// POST body { dry_run: true } lists what would be billed without touching Stripe.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

async function stripe(path: string, params?: Record<string, string>, method = 'POST') {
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

const out = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (secret && req.headers.get('x-cron-secret') !== secret) return out({ error: 'Forbidden' }, 403);
  const dryRun = (await req.json().catch(() => ({})))?.dry_run === true;

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const report: unknown[] = [];

  // 1) Settle earlier invoices.
  const { data: open } = await db.from('billing_charges').select('stripe_invoice_id')
    .eq('status', 'invoiced').not('stripe_invoice_id', 'is', null);
  for (const invId of [...new Set((open ?? []).map((r) => r.stripe_invoice_id))]) {
    if (dryRun) break;
    try {
      const inv = await stripe(`invoices/${invId}`, undefined, 'GET');
      const next = inv.status === 'paid' ? 'paid' : inv.status === 'uncollectible' || inv.status === 'void' ? 'failed' : null;
      if (next) await db.from('billing_charges').update({ status: next }).eq('stripe_invoice_id', invId).eq('status', 'invoiced');
    } catch (e) { report.push({ invoice: invId, error: (e as Error).message }); }
  }

  // 2) Bill pending charges, grouped by business.
  const { data: pending } = await db.from('billing_charges')
    .select('id, business_id, amount_cents, created_at, redemptions(circuits(title))')
    .eq('status', 'pending').is('refund_decision', null);
  const byBiz = new Map<string, any[]>();
  for (const c of pending ?? []) byBiz.set(c.business_id, [...(byBiz.get(c.business_id) ?? []), c]);

  for (const [bizId, charges] of byBiz) {
    const total = charges.reduce((s, c) => s + c.amount_cents, 0);
    const { data: biz } = await db.from('businesses').select('business_name, stripe_customer_id').eq('id', bizId).single();
    if (dryRun || !biz?.stripe_customer_id) {
      report.push({ business: biz?.business_name, videos: charges.length, total_cents: total, skipped: dryRun ? 'dry run' : 'no card on file' });
      continue;
    }
    try {
      const inv = await stripe('invoices', {
        customer: biz.stripe_customer_id,
        collection_method: 'charge_automatically',
        auto_advance: 'true',
        pending_invoice_items_behavior: 'exclude',
        description: 'Local Current — live videos this month',
        'metadata[business_id]': bizId,
      });
      for (const c of charges) {
        const title = c.redemptions?.circuits?.title ?? 'Event';
        await stripe('invoiceitems', {
          customer: biz.stripe_customer_id,
          invoice: inv.id,
          amount: String(c.amount_cents),
          currency: 'usd',
          description: `Live video — ${title}`,
          'metadata[charge_id]': c.id,
        });
      }
      const fin = await stripe(`invoices/${inv.id}/finalize`, { auto_advance: 'true' });
      let status = fin.status;
      if (status === 'open') {
        try { status = (await stripe(`invoices/${inv.id}/pay`)).status; } catch { /* Stripe retries automatically */ }
      }
      await db.from('billing_charges').update({
        status: status === 'paid' ? 'paid' : 'invoiced',
        stripe_invoice_id: inv.id,
        invoiced_at: new Date().toISOString(),
      }).in('id', charges.map((c) => c.id));
      report.push({ business: biz.business_name, videos: charges.length, total_cents: total, invoice: inv.id, status });
    } catch (e) {
      report.push({ business: biz.business_name, error: (e as Error).message });
    }
  }

  return out({ dry_run: dryRun, report });
});
