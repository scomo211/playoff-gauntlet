import { useState, useEffect, useMemo } from 'react'
import SalaryCapLayout from '../../components/salarycap/SalaryCapLayout'
import { PlayerAvatar, RookieBadge } from '../../components/ui'
import { supabase } from '../../lib/supabase'
import { displayOwnerName } from '../../lib/cap'
import type { Position } from '../../lib/salarycap-types'

// Types for auction results
interface AuctionResult {
  id: string
  winning_bid: number
  player: {
    id: string
    name: string
    position: string
    nfl_team: string | null
    is_rookie: boolean
    sleeper_player_id?: string
  }
  winner: {
    id: string
    owner_name: string
  }
}

interface OwnerSummary {
  id: string
  owner_name: string
  total_spent: number
  player_count: number
}

export default function Auction() {
  const [results, setResults] = useState<AuctionResult[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [positionFilter, setPositionFilter] = useState<string>('ALL')

  useEffect(() => {
    async function fetchAuctionResults() {
      try {
        setLoading(true)

        // Get the most recent auction
        const { data: auctionData, error: auctionError } = await supabase
          .from('salarycap_auction')
          .select('id')
          .order('created_at', { ascending: false })
          .limit(1)
          .single()

        if (auctionError) throw auctionError

        // Fetch all auction results
        const { data, error: resultsError } = await supabase
          .from('salarycap_auction_results')
          .select(`
            id,
            winning_bid,
            player:salarycap_players(id, name, position, nfl_team, is_rookie, sleeper_player_id),
            winner:salarycap_owners(id, owner_name)
          `)
          .eq('auction_id', auctionData.id)
          .order('winning_bid', { ascending: false })

        if (resultsError) throw resultsError

        // Transform data to match our interface
        const transformedResults: AuctionResult[] = (data || []).map(r => ({
          id: r.id,
          winning_bid: r.winning_bid,
          player: r.player as unknown as AuctionResult['player'],
          winner: r.winner as unknown as AuctionResult['winner'],
        }))

        setResults(transformedResults)
        setError(null)
      } catch (err) {
        console.error('Failed to fetch auction results:', err)
        setError(err instanceof Error ? err.message : 'Failed to load auction results')
      } finally {
        setLoading(false)
      }
    }

    fetchAuctionResults()
  }, [])

  // Group results by position
  const groupedByPosition = useMemo(() => {
    const groups: Record<string, AuctionResult[]> = {}

    results.forEach(result => {
      const pos = result.player?.position || 'Unknown'
      if (!groups[pos]) groups[pos] = []
      groups[pos].push(result)
    })

    // Sort each group by winning bid descending
    Object.keys(groups).forEach(pos => {
      groups[pos].sort((a, b) => b.winning_bid - a.winning_bid)
    })

    return groups
  }, [results])

  // Calculate owner summaries
  const ownerSummaries = useMemo(() => {
    const summaryMap = new Map<string, OwnerSummary>()

    results.forEach(result => {
      if (!result.winner) return
      const existing = summaryMap.get(result.winner.id)
      if (existing) {
        existing.total_spent += result.winning_bid
        existing.player_count += 1
      } else {
        summaryMap.set(result.winner.id, {
          id: result.winner.id,
          owner_name: result.winner.owner_name,
          total_spent: result.winning_bid,
          player_count: 1,
        })
      }
    })

    return Array.from(summaryMap.values()).sort((a, b) => b.total_spent - a.total_spent)
  }, [results])

  // Filter results
  const filteredResults = useMemo(() => {
    if (positionFilter === 'ALL') return results
    return results.filter(r => r.player?.position === positionFilter)
  }, [results, positionFilter])

  // Stats
  const totalSpent = results.reduce((sum, r) => sum + r.winning_bid, 0)
  const avgPrice = results.length > 0 ? Math.round(totalSpent / results.length) : 0
  const topPick = results[0]

  if (loading) {
    return (
      <SalaryCapLayout>
        <div className="flex items-center justify-center h-96">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-field-500" />
        </div>
      </SalaryCapLayout>
    )
  }

  if (error) {
    return (
      <SalaryCapLayout>
        <div className="text-center py-16">
          <p className="text-flag text-[14px]">{error}</p>
        </div>
      </SalaryCapLayout>
    )
  }

  return (
    <SalaryCapLayout>
      {/* Header */}
      <div className="mb-[20px]">
        <h1 className="font-display text-[28px] font-bold tracking-[-0.02em]">2026 Auction Results</h1>
        <p className="text-fg-muted text-[14px] mt-[4px]">
          All {results.length} players drafted in the auction, grouped by position.
        </p>
      </div>

      {/* Summary Stats */}
      <div className="grid grid-cols-4 gap-[12px] mb-[24px] max-[700px]:grid-cols-2">
        <div className="bg-surface-panel border border-hairline rounded-[12px] px-[16px] py-[14px]">
          <div className="font-data text-[10px] tracking-[0.12em] uppercase text-fg-subtle">Total Players</div>
          <div className="font-data font-bold text-[28px] mt-[4px] tabular-nums">{results.length}</div>
        </div>
        <div className="bg-surface-panel border border-hairline rounded-[12px] px-[16px] py-[14px]">
          <div className="font-data text-[10px] tracking-[0.12em] uppercase text-fg-subtle">Total Spent</div>
          <div className="font-data font-bold text-[28px] mt-[4px] tabular-nums text-gold-500">${totalSpent}</div>
        </div>
        <div className="bg-surface-panel border border-hairline rounded-[12px] px-[16px] py-[14px]">
          <div className="font-data text-[10px] tracking-[0.12em] uppercase text-fg-subtle">Avg Price</div>
          <div className="font-data font-bold text-[28px] mt-[4px] tabular-nums">${avgPrice}</div>
        </div>
        <div className="bg-surface-panel border border-hairline rounded-[12px] px-[16px] py-[14px]">
          <div className="font-data text-[10px] tracking-[0.12em] uppercase text-fg-subtle">Top Pick</div>
          <div className="font-semibold text-[16px] mt-[4px] truncate">{topPick?.player?.name || '-'}</div>
          {topPick && (
            <div className="font-data text-[11px] text-gold-500">${topPick.winning_bid}</div>
          )}
        </div>
      </div>

      {/* Two-column layout */}
      <div className="grid grid-cols-[1fr_280px] gap-[24px] items-start max-[900px]:grid-cols-1">
        {/* Main content - Position groups */}
        <div>
          {/* Position filter */}
          <div className="flex border border-hairline-strong rounded-[9px] overflow-hidden mb-[16px] w-fit">
            {['ALL', 'QB', 'RB', 'WR', 'TE'].map(pos => (
              <button
                key={pos}
                onClick={() => setPositionFilter(pos)}
                className={`px-[14px] py-[10px] font-data text-[11px] border-r border-hairline-strong last:border-r-0 transition-colors ${
                  positionFilter === pos
                    ? 'bg-field-500 text-[#04150c] font-bold'
                    : 'bg-surface-well text-fg-subtle hover:text-fg'
                }`}
              >
                {pos}
              </button>
            ))}
          </div>

          {/* Grouped by position */}
          {positionFilter === 'ALL' ? (
            // Show all positions as separate sections
            ['QB', 'RB', 'WR', 'TE'].map(position => {
              const positionResults = groupedByPosition[position] || []
              if (positionResults.length === 0) return null

              const positionTotal = positionResults.reduce((sum, r) => sum + r.winning_bid, 0)
              const positionAvg = Math.round(positionTotal / positionResults.length)

              return (
                <div key={position} className="mb-[28px]">
                  <div className="flex justify-between items-baseline pb-[10px] border-b border-hairline-strong mb-[8px]">
                    <div className="flex items-center gap-[12px]">
                      <h2 className="font-display font-semibold text-[18px]">{position}</h2>
                      <span className="font-data text-[11px] text-fg-subtle">{positionResults.length} players</span>
                    </div>
                    <div className="font-data text-[11px] text-fg-subtle">
                      Total <span className="font-bold text-gold-500">${positionTotal}</span>
                      {' · '}Avg <span className="font-bold">${positionAvg}</span>
                    </div>
                  </div>

                  <div className="space-y-[2px]">
                    {positionResults.map((result, idx) => (
                      <PositionResultRow key={result.id} result={result} rank={idx + 1} />
                    ))}
                  </div>
                </div>
              )
            })
          ) : (
            // Show single filtered position
            <div>
              <div className="flex justify-between items-baseline pb-[10px] border-b border-hairline-strong mb-[8px]">
                <div className="flex items-center gap-[12px]">
                  <h2 className="font-display font-semibold text-[18px]">{positionFilter}</h2>
                  <span className="font-data text-[11px] text-fg-subtle">{filteredResults.length} players</span>
                </div>
                <div className="font-data text-[11px] text-fg-subtle">
                  Total <span className="font-bold text-gold-500">${filteredResults.reduce((s, r) => s + r.winning_bid, 0)}</span>
                </div>
              </div>

              <div className="space-y-[2px]">
                {filteredResults.map((result, idx) => (
                  <PositionResultRow key={result.id} result={result} rank={idx + 1} />
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Sidebar - Owner Leaderboard */}
        <div className="sticky top-[64px] max-[900px]:static">
          <div className="bg-surface-panel border border-hairline rounded-[14px] px-[18px] py-[16px]">
            <h3 className="text-[14px] font-semibold mb-[14px]">Owner Spending</h3>
            <div className="space-y-[8px]">
              {ownerSummaries.map((owner, idx) => (
                <div
                  key={owner.id}
                  className="grid grid-cols-[24px_1fr_auto] gap-[10px] items-center py-[8px] border-b border-hairline last:border-none"
                >
                  <span className={`font-data font-bold text-[12px] tabular-nums ${
                    idx === 0 ? 'text-gold-500' : idx === 1 ? 'text-fg-muted' : idx === 2 ? 'text-amber-600' : 'text-fg-subtle'
                  }`}>
                    {idx + 1}
                  </span>
                  <div>
                    <div className="text-[13px] font-semibold truncate">{displayOwnerName(owner.owner_name)}</div>
                    <div className="font-data text-[10px] text-fg-subtle">{owner.player_count} players</div>
                  </div>
                  <span className="font-data font-bold text-[14px] tabular-nums text-gold-500">
                    ${owner.total_spent}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Position Breakdown */}
          <div className="bg-surface-panel border border-hairline rounded-[14px] px-[18px] py-[16px] mt-[14px]">
            <h3 className="text-[14px] font-semibold mb-[14px]">Position Breakdown</h3>
            <div className="space-y-[10px]">
              {['QB', 'RB', 'WR', 'TE'].map(pos => {
                const posResults = groupedByPosition[pos] || []
                const posTotal = posResults.reduce((s, r) => s + r.winning_bid, 0)
                const posAvg = posResults.length > 0 ? Math.round(posTotal / posResults.length) : 0
                const topPlayer = posResults[0]

                return (
                  <div key={pos} className="py-[8px] border-b border-hairline last:border-none">
                    <div className="flex justify-between items-center mb-[4px]">
                      <span className="font-data font-bold text-[12px]">{pos}</span>
                      <span className="font-data text-[11px] text-fg-subtle">{posResults.length} players</span>
                    </div>
                    <div className="flex justify-between items-center text-[11px]">
                      <span className="text-fg-muted">
                        Total <span className="font-data font-bold text-gold-500">${posTotal}</span>
                        {' · '}Avg <span className="font-data font-bold">${posAvg}</span>
                      </span>
                    </div>
                    {topPlayer && (
                      <div className="mt-[6px] text-[10px] text-fg-subtle">
                        Top: <span className="font-semibold text-fg">{topPlayer.player?.name}</span>
                        {' '}(<span className="text-gold-500">${topPlayer.winning_bid}</span>)
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </div>
    </SalaryCapLayout>
  )
}

// Individual result row component
function PositionResultRow({ result, rank }: { result: AuctionResult; rank: number }) {
  return (
    <div className="grid grid-cols-[28px_38px_1fr_auto_80px] gap-[10px] items-center py-[10px] border-b border-hairline last:border-none hover:bg-surface-well/30 transition-colors">
      {/* Rank */}
      <span className={`font-data font-bold text-[12px] tabular-nums text-center ${
        rank === 1 ? 'text-gold-500' : rank === 2 ? 'text-fg-muted' : rank === 3 ? 'text-amber-600' : 'text-fg-subtle'
      }`}>
        {rank}
      </span>

      {/* Avatar */}
      <PlayerAvatar
        name={result.player?.name || ''}
        position={(result.player?.position || 'QB') as Position}
        sleeperId={result.player?.sleeper_player_id}
        size="sm"
      />

      {/* Player info */}
      <div className="min-w-0">
        <div className="text-[13px] font-semibold truncate">
          {result.player?.name || 'Unknown'}
          {result.player?.is_rookie && <RookieBadge />}
        </div>
        <div className="font-data text-[10px] text-fg-subtle mt-[1px]">
          {result.player?.nfl_team || 'FA'}
        </div>
      </div>

      {/* Winner */}
      <div className="text-right">
        <div className="font-data text-[11px] text-fg-muted truncate max-w-[120px]">
          {displayOwnerName(result.winner?.owner_name)}
        </div>
      </div>

      {/* Price */}
      <div className="text-right">
        <span className="font-data font-bold text-[15px] tabular-nums text-gold-500">
          ${result.winning_bid}
        </span>
      </div>
    </div>
  )
}
