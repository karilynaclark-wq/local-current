-- Free during launch: every live video is recorded at $0, and the monthly bill is paused.
-- To undo: re-run create_billing_charge from business_billing.sql and set the cron job active.

CREATE OR REPLACE FUNCTION create_billing_charge() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_business UUID;
BEGIN
  IF NEW.redemption_id IS NULL THEN RETURN NEW; END IF;
  SELECT c.business_id INTO v_business
    FROM redemptions r JOIN circuits c ON c.id = r.circuit_id
    WHERE r.id = NEW.redemption_id;
  IF v_business IS NULL THEN RETURN NEW; END IF;
  INSERT INTO billing_charges (business_id, redemption_id, post_id, amount_cents, is_free, status)
  VALUES (v_business, NEW.redemption_id, NEW.id, 0, true, 'waived')
  ON CONFLICT (redemption_id) DO NOTHING;
  RETURN NEW;
END $$;

SELECT cron.alter_job(jobid, active := false) FROM cron.job WHERE jobname = 'billing-monthly';
