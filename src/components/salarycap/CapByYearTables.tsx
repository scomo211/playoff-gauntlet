import type { SalaryCapBonusCap, SalaryCapDeadCap, SalaryCapDeferredDeadCap } from '../../types/salarycap'

const LAST_SEASON = 2030 // bonus cap columns run through 2030

function yearsFrom(season: number) {
  const ys: number[] = []
  for (let y = season; y <= Math.max(LAST_SEASON, season + 3); y++) ys.push(y)
  return ys
}

const cell = (v: number, tone: 'dead' | 'bonus') => {
  if (!v) return <span className="text-fg-subtle/50">—</span>
  if (tone === 'dead') return <span className="text-flag">${v}</span>
  return <span className={v > 0 ? 'text-field-500' : 'text-flag'}>{v > 0 ? '+' : '−'}${Math.abs(v)}</span>
}

function Table({ title, subtitle, years, current, rows, totals, tone, empty }: {
  title: string
  subtitle: string
  years: number[]
  current: number
  rows: { key: string; label: string; detail: string; byYear: Record<number, number> }[]
  totals: Record<number, number>
  tone: 'dead' | 'bonus'
  empty: string
}) {
  return (
    <div className="mt-[34px]">
      <div className="pb-[10px] border-b border-hairline-strong">
        <h2 className="font-display font-semibold text-[18px]">{title}</h2>
        <div className="text-[11.5px] text-fg-subtle mt-[3px]">{subtitle}</div>
      </div>
      {rows.length === 0 ? (
        <div className="py-[14px] text-[13px] text-fg-subtle">{empty}</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[12px] sm:text-[13px] font-data tabular-nums">
            <thead>
              <tr className="text-[10px] tracking-[0.1em] text-fg-subtle">
                <th className="text-left font-normal py-[8px] pr-[8px]">&nbsp;</th>
                {years.map(y => (
                  <th key={y} className={`text-right font-normal py-[8px] px-[6px] ${y === current ? 'text-fg' : ''}`}>
                    {y === current ? `${y} (NOW)` : y}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.key} className="border-t border-hairline">
                  <td className="py-[8px] pr-[8px] font-sans">
                    <div className="text-[12.5px] sm:text-[13.5px] font-semibold truncate max-w-[180px] sm:max-w-none">{r.label}</div>
                    <div className="text-[10.5px] text-fg-subtle">{r.detail}</div>
                  </td>
                  {years.map(y => (
                    <td key={y} className={`text-right py-[8px] px-[6px] ${y === current ? 'bg-white/[0.03]' : ''}`}>{cell(r.byYear[y] || 0, tone)}</td>
                  ))}
                </tr>
              ))}
              <tr className="border-t border-hairline-strong font-bold">
                <td className="py-[9px] pr-[8px] font-sans text-[12px]">{tone === 'dead' ? 'Total dead cap' : 'Net bonus cap'}</td>
                {years.map(y => (
                  <td key={y} className={`text-right py-[9px] px-[6px] ${y === current ? 'bg-white/[0.03]' : ''}`}>{cell(totals[y] || 0, tone)}</td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

/**
 * All dead cap by season: offseason cuts (salarycap_dead_cap, which count from the
 * current season for `years_remaining` seasons) plus in-season drops
 * (salarycap_deferred_dead_cap, which start the season after the drop).
 */
export function DeadCapByYear({ season, deadCap, deferred }: {
  season: number
  deadCap: SalaryCapDeadCap[]
  deferred: SalaryCapDeferredDeadCap[]
}) {
  const years = yearsFrom(season)
  const rows = [
    ...deadCap.map(d => {
      const byYear: Record<number, number> = {}
      for (let i = 0; i < d.years_remaining; i++) byYear[season + i] = d.amount
      return { key: d.id, label: d.player_name, detail: `Cut ${d.cut_year} offseason · was $${d.original_salary}`, byYear, last: season + d.years_remaining - 1 }
    }),
    ...deferred.map(d => {
      const byYear: Record<number, number> = {}
      for (let y = d.first_season; y <= d.last_season; y++) byYear[y] = d.amount_per_year
      return { key: d.id, label: d.player_name, detail: `Dropped ${d.dropped_season}${d.dropped_week ? ` wk ${d.dropped_week}` : ''} · was $${d.original_salary}`, byYear, last: d.last_season }
    }),
  ].sort((a, b) => (b.byYear[season] || 0) - (a.byYear[season] || 0) || (b.byYear[season + 1] || 0) - (a.byYear[season + 1] || 0))

  const totals: Record<number, number> = {}
  for (const r of rows) for (const y of years) totals[y] = (totals[y] || 0) + (r.byYear[y] || 0)

  return (
    <Table
      title="Dead Cap"
      subtitle={`What cut and dropped players cost you each season. Players dropped during the season only count from ${season + 1} on.`}
      years={years}
      current={season}
      rows={rows}
      totals={totals}
      tone="dead"
      empty="No dead cap."
    />
  )
}

/** All bonus cap by season, one row per deal (+ received, − sent). */
export function BonusCapByYear({ season, entries }: { season: number; entries: SalaryCapBonusCap[] }) {
  const years = yearsFrom(season)
  const amount = (e: SalaryCapBonusCap, y: number) => (e as unknown as Record<string, number>)[`amount_${y}`] || 0
  const rows = entries
    .filter(e => years.some(y => amount(e, y)))
    .map(e => {
      const byYear: Record<number, number> = {}
      for (const y of years) byYear[y] = amount(e, y)
      const net = years.reduce((s, y) => s + byYear[y], 0)
      const other = e.corresponding_owner?.owner_name || e.corresponding_owner_name
      return { key: e.id, label: `${net >= 0 ? 'From' : 'To'} ${other}`, detail: `Traded ${e.trade_year}`, byYear }
    })
  const totals: Record<number, number> = {}
  for (const r of rows) for (const y of years) totals[y] = (totals[y] || 0) + (r.byYear[y] || 0)

  return (
    <Table
      title="Bonus Cap"
      subtitle={`Cap you've received (+) or traded away (−) in each season. Only ${season + 1} and later can still be traded.`}
      years={years}
      current={season}
      rows={rows}
      totals={totals}
      tone="bonus"
      empty="No bonus cap."
    />
  )
}
