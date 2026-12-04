import { useEffect, useState } from 'react'
import { useSalaryCapSettings } from '../../hooks/useSalaryCap'
import { getLeaguePhase } from '../../lib/leaguePhases'

/**
 * Trade deadline for the current season. Update each season.
 * 2026: Sunday Dec 6, 1:00 PM Eastern.
 */
export const TRADE_DEADLINE = new Date('2026-12-06T13:00:00-05:00')

const SHOW_BEFORE_MS = 14 * 24 * 3600 * 1000 // start showing two weeks out
const SHOW_AFTER_MS = 48 * 3600 * 1000       // "trades closed" notice for two days after

function countdown(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}h ${m}m ${String(sec).padStart(2, '0')}s`
  return `${m}m ${String(sec).padStart(2, '0')}s`
}

export default function TradeDeadlineBanner() {
  const { settings } = useSalaryCapSettings()
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  if (getLeaguePhase(settings) !== 'in_season') return null
  const left = TRADE_DEADLINE.getTime() - now
  if (left > SHOW_BEFORE_MS || left < -SHOW_AFTER_MS) return null

  const when = TRADE_DEADLINE.toLocaleString('en-US', {
    timeZone: 'America/New_York', weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  })

  if (left <= 0) {
    return (
      <div className="bg-surface-panel border-b border-hairline">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-[9px] text-[13px] text-fg-muted">
          🔒 The trade deadline has passed ({when} ET). Trades are closed for the rest of the season.
        </div>
      </div>
    )
  }

  const urgent = left < 24 * 3600 * 1000
  return (
    <div className={`border-b ${urgent ? 'bg-flag/15 border-flag/40' : 'bg-gold-500/10 border-gold-500/30'}`}>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-[9px] flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="text-[13px]">
          <span className={`font-semibold ${urgent ? 'text-flag' : 'text-gold-500'}`}>⏰ Trade deadline</span>
          <span className="text-fg-muted"> · {when} ET</span>
        </div>
        <div className={`font-data font-bold text-[14px] tabular-nums ${urgent ? 'text-flag' : 'text-gold-500'}`}>
          {countdown(left)} left
        </div>
      </div>
    </div>
  )
}
