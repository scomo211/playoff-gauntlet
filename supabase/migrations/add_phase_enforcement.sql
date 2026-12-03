-- ============================================================
-- League phase enforcement
-- Run AFTER add_league_phase.sql and add_sleeper_sync_tracking.sql
--
-- 1. Owners can only change their own contracts in the ways the
--    current league phase allows (mirrors src/lib/leaguePhases.ts):
--      offseason   -> offseason_decision (keep / cut / tag)
--      post_draft  -> years_total / years_remaining on this year's
--                     auction contracts (1-3 years, or 5 for rookies)
--    Every other column is never editable by owners.
--    Admins, server code (service role) and the SQL editor are exempt.
-- 2. Every phase change is recorded in salarycap_phase_history.
-- ============================================================

CREATE OR REPLACE FUNCTION salarycap_guard_contract_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_phase TEXT;
  v_season INTEGER;
  v_is_rookie BOOLEAN;
BEGIN
  -- Trusted callers: server code (service role) and direct SQL (no JWT)
  IF COALESCE(auth.role(), '') NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  -- League admins can fix anything
  IF EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND is_admin = TRUE) THEN
    RETURN NEW;
  END IF;

  SELECT league_phase, current_season INTO v_phase, v_season
  FROM salarycap_settings WHERE id = 1;

  -- Fields owners may never change
  IF NEW.owner_id            IS DISTINCT FROM OLD.owner_id
  OR NEW.player_id           IS DISTINCT FROM OLD.player_id
  OR NEW.salary              IS DISTINCT FROM OLD.salary
  OR NEW.acquisition_type    IS DISTINCT FROM OLD.acquisition_type
  OR NEW.acquisition_year    IS DISTINCT FROM OLD.acquisition_year
  OR NEW.is_franchise_tagged IS DISTINCT FROM OLD.is_franchise_tagged
  OR NEW.contract_status     IS DISTINCT FROM OLD.contract_status
  OR NEW.dead_cap_if_cut     IS DISTINCT FROM OLD.dead_cap_if_cut
  OR NEW.notes               IS DISTINCT FROM OLD.notes
  OR NEW.created_at          IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Only the commissioner can change that part of a contract'
      USING ERRCODE = '42501';
  END IF;

  -- Keep / cut / tag decisions: offseason only
  IF NEW.offseason_decision IS DISTINCT FROM OLD.offseason_decision
     AND v_phase IS DISTINCT FROM 'offseason' THEN
    RAISE EXCEPTION 'Offseason decisions are closed (league phase: %)', v_phase
      USING ERRCODE = '42501';
  END IF;

  -- Contract lengths: post-draft only, this year's auction picks only
  IF NEW.years_total     IS DISTINCT FROM OLD.years_total
  OR NEW.years_remaining IS DISTINCT FROM OLD.years_remaining THEN
    IF v_phase IS DISTINCT FROM 'post_draft' THEN
      RAISE EXCEPTION 'Contract lengths are locked (league phase: %)', v_phase
        USING ERRCODE = '42501';
    END IF;
    IF OLD.acquisition_type <> 'auction' OR OLD.acquisition_year <> v_season THEN
      RAISE EXCEPTION 'Only contracts from this year''s auction can have their length set'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.years_remaining <> NEW.years_total THEN
      RAISE EXCEPTION 'Years remaining must equal contract length for a new contract'
        USING ERRCODE = '22023';
    END IF;
    SELECT is_rookie INTO v_is_rookie FROM salarycap_players WHERE id = OLD.player_id;
    IF NOT (NEW.years_total IN (1, 2, 3) OR (NEW.years_total = 5 AND COALESCE(v_is_rookie, FALSE))) THEN
      RAISE EXCEPTION 'Invalid contract length: % (1-3 years, or 5 for rookies)', NEW.years_total
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS salarycap_contracts_phase_guard ON salarycap_contracts;
CREATE TRIGGER salarycap_contracts_phase_guard
  BEFORE UPDATE ON salarycap_contracts
  FOR EACH ROW EXECUTE FUNCTION salarycap_guard_contract_update();

-- ------------------------------------------------------------
-- Phase history
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS salarycap_phase_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  from_phase TEXT,
  to_phase TEXT NOT NULL,
  season INTEGER,
  changed_by UUID,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE salarycap_phase_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated can view salarycap_phase_history" ON salarycap_phase_history;
CREATE POLICY "Authenticated can view salarycap_phase_history" ON salarycap_phase_history
  FOR SELECT TO authenticated USING (true);

CREATE OR REPLACE FUNCTION salarycap_log_phase_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.league_phase IS DISTINCT FROM OLD.league_phase THEN
    INSERT INTO salarycap_phase_history (from_phase, to_phase, season, changed_by)
    VALUES (OLD.league_phase, NEW.league_phase, NEW.current_season, auth.uid());
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS salarycap_settings_phase_log ON salarycap_settings;
CREATE TRIGGER salarycap_settings_phase_log
  AFTER UPDATE ON salarycap_settings
  FOR EACH ROW EXECUTE FUNCTION salarycap_log_phase_change();

-- Record where we are today as the starting point
INSERT INTO salarycap_phase_history (from_phase, to_phase, season)
SELECT NULL, league_phase, current_season FROM salarycap_settings WHERE id = 1
AND NOT EXISTS (SELECT 1 FROM salarycap_phase_history);
