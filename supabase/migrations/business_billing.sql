-- Business billing: first live video free, then $20 per live video, billed monthly.
-- One charge per redemption (one creator per event), created when its first post lands.

ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT,
  ADD COLUMN IF NOT EXISTS card_brand TEXT,
  ADD COLUMN IF NOT EXISTS card_last4 TEXT;

CREATE TABLE IF NOT EXISTS billing_charges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  redemption_id UUID NOT NULL UNIQUE REFERENCES redemptions(id) ON DELETE CASCADE,
  post_id UUID REFERENCES posts(id) ON DELETE SET NULL,
  amount_cents INTEGER NOT NULL,
  is_free BOOLEAN NOT NULL DEFAULT false,
  -- pending -> invoiced -> paid ; or waived (free / no card) ; refunded
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','invoiced','paid','failed','refunded','waived')),
  stripe_invoice_id TEXT,
  invoiced_at TIMESTAMPTZ,
  refund_reason TEXT,
  refund_requested_at TIMESTAMPTZ,
  refund_decision TEXT CHECK (refund_decision IN ('approved','denied')),
  refund_decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS billing_charges_business_idx ON billing_charges(business_id, created_at DESC);

ALTER TABLE billing_charges ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS billing_charges_owner_read ON billing_charges;
CREATE POLICY billing_charges_owner_read ON billing_charges FOR SELECT
  USING (is_admin() OR business_id IN (SELECT id FROM businesses WHERE profile_id = auth.uid()));
-- No client writes: charges are created by trigger, changed by edge functions (service role).

CREATE OR REPLACE FUNCTION create_billing_charge() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_business UUID;
  v_first BOOLEAN;
BEGIN
  IF NEW.redemption_id IS NULL THEN RETURN NEW; END IF;
  SELECT c.business_id INTO v_business
    FROM redemptions r JOIN circuits c ON c.id = r.circuit_id
    WHERE r.id = NEW.redemption_id;
  IF v_business IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext(v_business::text));
  v_first := NOT EXISTS (SELECT 1 FROM billing_charges WHERE business_id = v_business);
  INSERT INTO billing_charges (business_id, redemption_id, post_id, amount_cents, is_free, status)
  VALUES (v_business, NEW.redemption_id, NEW.id,
          CASE WHEN v_first THEN 0 ELSE 2500 END,
          v_first,
          CASE WHEN v_first THEN 'waived' ELSE 'pending' END)
  ON CONFLICT (redemption_id) DO NOTHING;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS posts_billing_charge ON posts;
CREATE TRIGGER posts_billing_charge AFTER INSERT ON posts
  FOR EACH ROW EXECUTE FUNCTION create_billing_charge();
