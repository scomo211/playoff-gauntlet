-- Add league_phase column to salarycap_settings
-- Phases: offseason, pre_draft, auction, post_draft, in_season

ALTER TABLE salarycap_settings
ADD COLUMN IF NOT EXISTS league_phase TEXT DEFAULT 'post_draft';

-- Add check constraint for valid phases
ALTER TABLE salarycap_settings DROP CONSTRAINT IF EXISTS league_phase_valid;
ALTER TABLE salarycap_settings
ADD CONSTRAINT league_phase_valid CHECK (
  league_phase IN ('offseason', 'pre_draft', 'auction', 'post_draft', 'in_season')
);

-- Set initial value based on current state
-- Since offseason_finalized is true and auction is completed, we're in post_draft
UPDATE salarycap_settings
SET league_phase = 'post_draft'
WHERE league_phase IS NULL;

COMMENT ON COLUMN salarycap_settings.league_phase IS 'Current phase of the league: offseason (roster decisions), pre_draft (locked, waiting), auction (live bidding), post_draft (contract lengths), in_season (active season)';
