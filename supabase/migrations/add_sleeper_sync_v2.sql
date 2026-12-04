-- ============================================================
-- Sleeper sync v2 support
--
-- 1. salarycap_deferred_dead_cap: dead cap from IN-SEASON drops.
--    League rule: a drop during season S only charges 40% for the
--    contract's seasons after S. These rows do NOT count against the
--    current season's cap; at the offseason rollover they are moved
--    into salarycap_dead_cap.
-- 2. Link bonus cap entries and transaction log rows to the Sleeper
--    transaction that caused them.
-- 3. In-season pickups are ordinary active contracts with
--    acquisition_type = 'free_agent', $0, 0 years (no schema change).
-- ============================================================

CREATE TABLE IF NOT EXISTS salarycap_deferred_dead_cap (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES salarycap_owners(id) ON DELETE CASCADE,
  player_id UUID REFERENCES salarycap_players(id) ON DELETE SET NULL,
  player_name TEXT NOT NULL,
  amount_per_year INTEGER NOT NULL,          -- 40% of salary, rounded up
  first_season INTEGER NOT NULL,             -- first season it counts (drop season + 1)
  last_season INTEGER NOT NULL,              -- last season of the original contract
  original_salary INTEGER NOT NULL,
  contract_acquisition_year INTEGER,
  contract_years_total INTEGER,
  dropped_season INTEGER NOT NULL,
  dropped_week INTEGER,
  sleeper_transaction_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (last_season >= first_season),
  CHECK (first_season > dropped_season)
);

CREATE INDEX IF NOT EXISTS idx_deferred_dead_cap_owner ON salarycap_deferred_dead_cap(owner_id);

ALTER TABLE salarycap_deferred_dead_cap ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated can view salarycap_deferred_dead_cap" ON salarycap_deferred_dead_cap;
CREATE POLICY "Authenticated can view salarycap_deferred_dead_cap" ON salarycap_deferred_dead_cap
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "Admins can manage salarycap_deferred_dead_cap" ON salarycap_deferred_dead_cap;
CREATE POLICY "Admins can manage salarycap_deferred_dead_cap" ON salarycap_deferred_dead_cap
  FOR ALL USING (EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND is_admin = TRUE));

ALTER TABLE salarycap_bonus_cap ADD COLUMN IF NOT EXISTS sleeper_transaction_id TEXT;
ALTER TABLE salarycap_transactions ADD COLUMN IF NOT EXISTS sleeper_transaction_id TEXT;

COMMENT ON TABLE salarycap_deferred_dead_cap IS
  'Dead cap from in-season drops. Counts from first_season (never the drop season). Moved into salarycap_dead_cap at the offseason rollover.';
