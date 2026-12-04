-- Table to track which Sleeper transactions we've already processed
-- Prevents duplicate processing on re-runs

CREATE TABLE IF NOT EXISTS salarycap_sleeper_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sleeper_transaction_id TEXT UNIQUE NOT NULL,
  transaction_type TEXT NOT NULL,
  week INTEGER NOT NULL,
  season INTEGER NOT NULL,
  raw_data JSONB,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for quick lookups
CREATE INDEX idx_sleeper_transactions_lookup
ON salarycap_sleeper_transactions(sleeper_transaction_id);

CREATE INDEX idx_sleeper_transactions_week_season
ON salarycap_sleeper_transactions(season, week);

-- Add 'dropped_mid_season' as valid contract status
-- This marks contracts where player was dropped during the season
-- Dead cap will be calculated at offseason
ALTER TABLE salarycap_contracts
DROP CONSTRAINT IF EXISTS salarycap_contracts_contract_status_check;

ALTER TABLE salarycap_contracts
ADD CONSTRAINT salarycap_contracts_contract_status_check
CHECK (contract_status IN ('active', 'expired', 'free_agent_pickup', 'dropped_mid_season'));

COMMENT ON TABLE salarycap_sleeper_transactions IS 'Tracks processed Sleeper transactions to prevent duplicate syncs';
COMMENT ON COLUMN salarycap_sleeper_transactions.raw_data IS 'Full transaction JSON from Sleeper API for audit purposes';

-- Sync log table to track when syncs run and their results
CREATE TABLE IF NOT EXISTS salarycap_sync_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sync_type TEXT NOT NULL,
  season INTEGER NOT NULL,
  week INTEGER,
  result JSONB,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_sync_log_synced_at ON salarycap_sync_log(synced_at DESC);

COMMENT ON TABLE salarycap_sync_log IS 'Audit log of all roster syncs with Sleeper';
