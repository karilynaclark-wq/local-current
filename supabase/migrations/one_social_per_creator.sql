-- A TikTok or Instagram account can be connected to only one creator account.
-- Businesses are not affected. Existing rows are left alone; daily syncs don't trip this
-- because the platform's user id doesn't change.
CREATE OR REPLACE FUNCTION one_social_per_creator() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.connection_type <> 'oauth' OR NEW.external_user_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.external_user_id IS NOT DISTINCT FROM OLD.external_user_id
     AND NEW.connection_type = OLD.connection_type THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = NEW.profile_id AND role = 'creator') THEN RETURN NEW; END IF;

  -- Two people connecting the same account at the same moment: one waits for the other.
  PERFORM pg_advisory_xact_lock(hashtext(NEW.platform || ':' || NEW.external_user_id));
  IF EXISTS (
    SELECT 1 FROM social_connections s JOIN profiles p ON p.id = s.profile_id
     WHERE s.platform = NEW.platform AND s.external_user_id = NEW.external_user_id
       AND s.connection_type = 'oauth' AND s.profile_id <> NEW.profile_id AND p.role = 'creator'
  ) THEN
    RAISE EXCEPTION 'already_connected';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS one_social_per_creator ON social_connections;
CREATE TRIGGER one_social_per_creator BEFORE INSERT OR UPDATE ON social_connections
  FOR EACH ROW EXECUTE FUNCTION one_social_per_creator();
