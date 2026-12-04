import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import SalaryCapLayout from '../../components/salarycap/SalaryCapLayout'
import PlayerCard from '../../components/salarycap/PlayerCard'
import { CapLedgerBar, PlayerAvatar, RookieBadge } from '../../components/ui'
import {
  useSalaryCapTeam,
  useBonusCap,
  useIsSalaryCapOwner,
  useSalaryCapSettings,
} from '../../hooks/useSalaryCap'
import { ROSTER_MAX, BASE_CAP, money } from '../../lib/cap'
import { supabase } from '../../lib/supabase'
import type { SalaryCapDeferredDeadCap } from '../../types/salarycap'

// Position labels for grouping
const POSITIONS = [
  { key: 'QB', label: 'Quarterbacks' },
  { key: 'RB', label: 'Running Backs' },
  { key: 'WR', label: 'Wide Receivers' },
  { key: 'TE', label: 'Tight Ends' },
]

// Contract dots
function Dots({ years, isTag = false }: { years: number; isTag?: boolean }) {
  return (
    <div className="flex gap-[4px] sm:gap-[9px]">
      {[0, 1, 2, 3, 4].map(i => (
        <i
          key={i}
          className={`block w-[14px] h-[14px] sm:w-[11px] sm:h-[11px] rounded-full border ${
            i < years
              ? isTag
                ? 'bg-gold-500 border-gold-500'
                : 'bg-field-500 border-field-500'
              : 'bg-[#242c37] border-[#2c3542]'
          }`}
        />
      ))}
    </div>
  )
}

// Franchise tag badge
function TagBadge() {
  return (
    <span className="inline-block font-data text-[9px] font-bold text-gold-500 bg-gold-500/15 px-[5px] py-[1px] rounded-[4px] ml-[6px]">
      TAG
    </span>
  )
}

// In-season free agent pickup ($0, no contract years)
function FaBadge() {
  return (
    <span className="inline-block font-data text-[9px] font-bold text-sky-400 bg-sky-400/15 px-[5px] py-[1px] rounded-[4px] ml-[6px]">
      FA
    </span>
  )
}

// Position colors for section headers
const POS_COLOR: Record<string, string> = {
  QB: 'text-pos-qb',
  RB: 'text-pos-rb',
  WR: 'text-pos-wr',
  TE: 'text-pos-te',
}

export default function SalaryCapInSeason() {
  const { ownerId: routeOwnerId } = useParams<{ ownerId: string }>()
  const { ownerId: myOwnerId, loading: ownerLoading } = useIsSalaryCapOwner()
  const { settings, loading: settingsLoading } = useSalaryCapSettings()

  // Determine which owner to show
  const ownerId = routeOwnerId || myOwnerId
  const isMyTeam = !routeOwnerId || routeOwnerId === myOwnerId

  const { owner, contracts, deadCap, loading } = useSalaryCapTeam(ownerId || '')
  const { net2026: bonusCapTotal } = useBonusCap(ownerId || '')

  // Dead cap from in-season drops; starts next season, so it is not in this season's cap math
  const [futureDeadCap, setFutureDeadCap] = useState<SalaryCapDeferredDeadCap[]>([])
  useEffect(() => {
    if (!ownerId) return
    supabase
      .from('salarycap_deferred_dead_cap')
      .select('*')
      .eq('owner_id', ownerId)
      .order('created_at')
      .then(({ data }) => setFutureDeadCap(data || []))
  }, [ownerId])

  // Player card modal
  const [selectedPlayer, setSelectedPlayer] = useState<{
    sleeperId: string
    name: string
    position: string
  } | null>(null)

  // Loading state
  if (loading || ownerLoading || settingsLoading) {
    return (
      <SalaryCapLayout>
        <div className="flex items-center justify-center h-96">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-field-500" />
        </div>
      </SalaryCapLayout>
    )
  }

  if (!owner) {
    return (
      <SalaryCapLayout>
        <div className="text-center py-16">
          <p className="text-fg-muted text-[14px]">Owner not found</p>
        </div>
      </SalaryCapLayout>
    )
  }

  // Calculate effective salaries (franchise tags use position averages)
  const TAG_COST_BY_POSITION: Record<string, number> = { QB: 40, RB: 99, WR: 74, TE: 22 }

  const contractsWithEffectiveSalary = (contracts || []).map(c => ({
    ...c,
    effectiveSalary: c.is_franchise_tagged
      ? Math.max(TAG_COST_BY_POSITION[c.player?.position || ''] || 0, c.salary)
      : c.salary,
  }))

  // Group by position
  const byPosition = POSITIONS.map(pos => ({
    ...pos,
    contracts: contractsWithEffectiveSalary
      .filter(c => c.player?.position === pos.key)
      .sort((a, b) => b.effectiveSalary - a.effectiveSalary),
  }))

  // Cap calculations
  const rosterCount = contracts?.length || 0
  const deadCapTotal = deadCap?.reduce((sum, d) => sum + d.amount, 0) || 0
  const salaries = contractsWithEffectiveSalary.reduce((sum, c) => sum + c.effectiveSalary, 0)
  const totalCap = (settings?.salary_cap || BASE_CAP) + bonusCapTotal
  const available = totalCap - salaries - deadCapTotal
  const capHealth = available < 0 ? 'bad' : available < 50 ? 'warn' : ''

  return (
    <>
    <SalaryCapLayout>
      <div className="space-y-5">
        {/* Header */}
        <div>
          <h1 className="font-display font-semibold text-[29px] tracking-[-0.02em] text-fg">
            {isMyTeam ? 'My Team' : owner.owner_name}
          </h1>
          <div className="text-fg-muted text-[14px] mt-[5px]">
            {owner.team_name || owner.owner_name} · {settings?.current_season || 2026} Season
          </div>
        </div>

        {/* Season Status Banner */}
        <div className="bg-field-500/10 border border-field-500/30 rounded-lg px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="w-2 h-2 bg-field-500 rounded-full animate-pulse" />
            <span className="text-field-400 font-medium text-[14px]">Season in Progress</span>
            <span className="text-fg-subtle text-[13px]">· Roster changes happen in Sleeper</span>
          </div>
        </div>

        {/* Two-column layout */}
        <div className="grid grid-cols-[1fr_268px] gap-[26px] items-start max-[900px]:grid-cols-1">
          {/* Main content */}
          <div>
            {/* Roster Section */}
            <div className="mt-0">
              <div className="flex justify-between items-baseline pb-[10px] border-b border-hairline-strong mb-[3px]">
                <div>
                  <h2 className="font-display font-semibold text-[18px]">
                    Roster
                    <span className="sm:hidden ml-[8px] font-data text-[11px] font-normal text-fg-subtle">
                      {rosterCount}/{ROSTER_MAX}
                    </span>
                  </h2>
                  <div className="text-[11.5px] text-fg-subtle mt-[3px] max-sm:hidden">
                    {settings?.current_season || 2026} season roster with contract details.
                  </div>
                </div>
                <div className="hidden sm:block font-data text-[10.5px] tracking-[0.1em] text-fg-subtle">
                  {rosterCount} / {ROSTER_MAX} FILLED
                </div>
              </div>

              {/* Grouped by position */}
              {byPosition.map(({ key, label, contracts: posContracts }) => {
                if (posContracts.length === 0) return null

                return (
                  <div key={key} className="mt-[20px]">
                    {/* Position header */}
                    <div className="flex items-center gap-[10px] py-[8px] border-b border-hairline">
                      <span className={`font-data text-[10px] font-bold tracking-[0.14em] uppercase ${POS_COLOR[key]}`}>
                        {label}
                      </span>
                      <span className="font-data text-[10px] text-fg-subtle">{posContracts.length}</span>
                    </div>

                    {/* Player rows */}
                    {posContracts.map(contract => (
                      <div
                        key={contract.id}
                        className="grid grid-cols-[36px_1fr_90px_44px] sm:grid-cols-[42px_1fr_112px_54px] gap-[8px] sm:gap-[13px] items-center py-[10px] sm:py-[12px] border-b border-hairline last:border-none"
                      >
                        <div className="w-[36px] h-[36px] sm:w-[42px] sm:h-[42px] flex-shrink-0 rounded-[10px] sm:rounded-[11px] overflow-hidden flex items-center justify-center">
                          <PlayerAvatar
                            name={contract.player?.name || 'Unknown'}
                            position={(contract.player?.position || 'QB') as 'QB' | 'RB' | 'WR' | 'TE'}
                            sleeperId={contract.player?.sleeper_player_id}
                            size="md"
                          />
                        </div>

                        <div className="min-w-0 overflow-hidden flex flex-col justify-center gap-[2px] sm:gap-0 sm:block">
                          <button
                            onClick={() => contract.player?.sleeper_player_id && setSelectedPlayer({
                              sleeperId: contract.player.sleeper_player_id,
                              name: contract.player.name,
                              position: contract.player.position,
                            })}
                            className="text-left hover:text-field-400 transition w-full"
                          >
                            <div className="text-[12px] sm:text-[14px] font-semibold truncate leading-tight">
                              {contract.player?.name || 'Unknown Player'}
                              {contract.player?.is_rookie && <RookieBadge />}
                              {contract.is_franchise_tagged && <TagBadge />}
                              {contract.acquisition_type === 'free_agent' && <FaBadge />}
                            </div>
                          </button>
                          <div className="font-data text-[9px] sm:text-[10.5px] text-fg-subtle truncate leading-tight">
                            <span>{contract.player?.nfl_team || 'FA'}</span>
                            <span className="hidden sm:inline">
                              {contract.is_franchise_tagged
                                ? ' · franchise tag'
                                : contract.acquisition_type === 'free_agent'
                                  ? ' · free agent pickup'
                                  : contract.acquisition_year && ` · signed ${contract.acquisition_year}`
                              }
                            </span>
                          </div>
                        </div>

                        <Dots years={contract.is_franchise_tagged ? 1 : contract.years_remaining} isTag={contract.is_franchise_tagged} />

                        <div className={`text-right font-data font-bold text-[14px] sm:text-[17px] tabular-nums flex-shrink-0 ${
                          contract.is_franchise_tagged ? 'text-gold-500' : 'text-fg'
                        }`}>
                          ${contract.effectiveSalary}
                        </div>
                      </div>
                    ))}
                  </div>
                )
              })}
            </div>
          </div>

          {/* Sidebar - Cap Summary */}
          <div className="sticky top-[64px] max-[900px]:static">
            <div className="bg-surface-panel border border-hairline rounded-[14px] px-[18px] py-[16px]">
              <div className="flex items-center justify-between mb-[18px]">
                <h3 className="text-[14px] font-semibold">Salary Cap</h3>
                <span className={`font-data font-bold text-[20px] tabular-nums ${
                  capHealth === 'bad' ? 'text-flag' : capHealth === 'warn' ? 'text-gold-500' : 'text-field-500'
                }`}>
                  {money(available)}
                </span>
              </div>

              {/* Cap ledger */}
              <div className="mb-[16px]">
                <CapLedgerBar cap={{ baseCap: settings?.salary_cap || BASE_CAP, bonusCap: bonusCapTotal, salaries, deadCap: deadCapTotal, available }} />
              </div>

              {/* Divider */}
              <div className="h-[1px] bg-hairline my-[14px]" />

              {/* Roster count */}
              <div className="flex items-center justify-between">
                <span className="text-[12px] text-fg-muted">Roster</span>
                <span className="font-data font-bold text-[14px] tabular-nums">
                  {rosterCount} / {ROSTER_MAX}
                </span>
              </div>
            </div>

            {/* Dead Cap Details */}
            {deadCap && deadCap.length > 0 && (
              <div className="bg-surface-panel border border-hairline rounded-[14px] px-[18px] py-[16px] mt-[14px]">
                <h3 className="text-[14px] font-semibold mb-[12px]">Dead Cap</h3>
                <div className="space-y-[8px]">
                  {deadCap.map(dc => (
                    <div key={dc.id} className="flex justify-between items-center text-[12px]">
                      <span className="text-fg-muted truncate mr-[8px]">{dc.player_name}</span>
                      <span className="font-data font-bold text-flag tabular-nums">${dc.amount}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Future dead cap from in-season drops */}
            {futureDeadCap.length > 0 && (
              <div className="bg-surface-panel border border-hairline rounded-[14px] px-[18px] py-[16px] mt-[14px]">
                <h3 className="text-[14px] font-semibold">Upcoming Dead Cap</h3>
                <div className="text-[11px] text-fg-subtle mt-[3px] mb-[12px]">
                  From players dropped this season. Starts in {(settings?.current_season || 2026) + 1}; doesn't affect this year's cap.
                </div>
                <div className="space-y-[8px]">
                  {futureDeadCap.map(d => (
                    <div key={d.id} className="flex justify-between items-center text-[12px] gap-[8px]">
                      <span className="text-fg-muted truncate">{d.player_name}</span>
                      <span className="font-data text-fg-subtle whitespace-nowrap tabular-nums">
                        <span className="font-bold text-gold-500">${d.amount_per_year}</span>/yr ·{' '}
                        {d.first_season === d.last_season ? d.first_season : `${d.first_season}–${String(d.last_season).slice(2)}`}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </SalaryCapLayout>

    {/* Player Card Modal */}
    {selectedPlayer && (
      <PlayerCard
        sleeperId={selectedPlayer.sleeperId}
        playerName={selectedPlayer.name}
        position={selectedPlayer.position}
        onClose={() => setSelectedPlayer(null)}
      />
    )}
    </>
  )
}
