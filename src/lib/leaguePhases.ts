import type { LeaguePhase, SalaryCapSettings } from '../types/salarycap'

/**
 * Single source of truth for what each league phase allows.
 *
 * The database enforces the owner-editable rules too
 * (supabase/migrations/add_phase_enforcement.sql) — keep them in sync.
 */
export interface PhaseRules {
  /** Owners can make keep / cut / franchise-tag decisions */
  offseasonDecisions: boolean
  /** Owners can set lengths on contracts from this year's auction */
  editContractLengths: boolean
  /** Weekly Sleeper roster sync runs */
  sleeperSync: boolean
}

/** Which owner-facing team page a phase shows */
export type PhaseView = 'offseason' | 'draft' | 'in_season'

export interface PhaseConfig {
  id: LeaguePhase
  label: string
  description: string
  view: PhaseView
  rules: PhaseRules
}

export const LEAGUE_PHASES: PhaseConfig[] = [
  {
    id: 'offseason',
    label: 'Offseason',
    description: 'Keep, cut and franchise-tag decisions',
    view: 'offseason',
    rules: { offseasonDecisions: true, editContractLengths: false, sleeperSync: false },
  },
  {
    id: 'pre_draft',
    label: 'Pre-Draft',
    description: 'Rosters locked, waiting for the auction',
    view: 'draft',
    rules: { offseasonDecisions: false, editContractLengths: false, sleeperSync: false },
  },
  {
    id: 'auction',
    label: 'Auction',
    description: 'Live bidding',
    view: 'draft',
    rules: { offseasonDecisions: false, editContractLengths: false, sleeperSync: false },
  },
  {
    id: 'post_draft',
    label: 'Post-Draft',
    description: 'Owners set contract lengths for new auction picks',
    view: 'draft',
    rules: { offseasonDecisions: false, editContractLengths: true, sleeperSync: false },
  },
  {
    id: 'in_season',
    label: 'In-Season',
    description: 'Contracts locked, rosters managed in Sleeper',
    view: 'in_season',
    // sleeperSync stays off until the sync is rebuilt (api/sleeper-sync*.ts return 503)
    rules: { offseasonDecisions: false, editContractLengths: false, sleeperSync: false },
  },
]

const BY_ID = Object.fromEntries(LEAGUE_PHASES.map(p => [p.id, p])) as Record<LeaguePhase, PhaseConfig>

/**
 * The league's current phase. Falls back to the legacy offseason_finalized
 * flag for databases where the league_phase column hasn't been added yet.
 */
export function getLeaguePhase(settings: Pick<SalaryCapSettings, 'league_phase' | 'offseason_finalized'> | null | undefined): LeaguePhase | null {
  if (!settings) return null
  if (settings.league_phase && BY_ID[settings.league_phase]) return settings.league_phase
  return settings.offseason_finalized ? 'post_draft' : 'offseason'
}

export function getPhaseConfig(phase: LeaguePhase | null | undefined): PhaseConfig | null {
  return phase ? BY_ID[phase] ?? null : null
}

export function getPhaseRules(phase: LeaguePhase | null | undefined): PhaseRules {
  return getPhaseConfig(phase)?.rules ?? { offseasonDecisions: false, editContractLengths: false, sleeperSync: false }
}
