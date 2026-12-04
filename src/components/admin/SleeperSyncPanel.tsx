import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import type { SyncPlan, PlannedTx, BonusCapEntry, ApplyResult } from '../../../api/_lib/sleeperSync'

const apiBase = import.meta.env.VITE_API_URL || ''

/** Bonus cap entry being typed for one trade. */
interface BonusDraft { payer: string; receiver: string; amounts: Record<string, string> }

async function callSync(body: object) {
  const { data: { session } } = await supabase.auth.getSession()
  const r = await fetch(`${apiBase}/api/sleeper-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token ?? ''}` },
    body: JSON.stringify(body),
  })
  const data = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`)
  return data
}

function tradeOwners(tx: PlannedTx): string[] {
  const s = new Set<string>()
  for (const c of tx.changes) if (c.kind === 'trade') { s.add(c.fromOwnerId); s.add(c.toOwnerId) }
  return [...s]
}

export default function SleeperSyncPanel() {
  const [plan, setPlan] = useState<SyncPlan | null>(null)
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ApplyResult | null>(null)
  const [bonus, setBonus] = useState<Record<string, BonusDraft>>({})
  const [lastSync, setLastSync] = useState<string | null>(null)

  useEffect(() => {
    supabase.from('salarycap_sync_log').select('synced_at').eq('sync_type', 'sleeper_sync_v2')
      .order('synced_at', { ascending: false }).limit(1)
      .then(({ data }) => setLastSync(data?.[0]?.synced_at ?? null))
  }, [result])

  const preview = async () => {
    setBusy('preview'); setError(null); setResult(null)
    try {
      const p: SyncPlan = await callSync({ action: 'preview' })
      setPlan(p)
      setBonus({})
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(null) }
  }

  const futureYears = plan ? [1, 2, 3, 4].map(i => String(plan.season + i)).filter(y => Number(y) <= 2030) : []

  const bonusEntries = (): BonusCapEntry[] => Object.entries(bonus).flatMap(([id, b]) => {
    const amounts = Object.fromEntries(Object.entries(b.amounts).map(([y, v]) => [y, Number(v)]).filter(([, v]) => (v as number) > 0))
    if (!b.payer || !b.receiver || !Object.keys(amounts).length) return []
    return [{ sleeperTransactionId: id, payerOwnerId: b.payer, receiverOwnerId: b.receiver, amounts }]
  })

  const apply = async () => {
    if (!plan) return
    const entries = bonusEntries()
    const msg = `Apply ${plan.transactions.length} Sleeper moves` +
      (entries.length ? ` and ${entries.length} bonus cap deal${entries.length > 1 ? 's' : ''}` : ' with no bonus cap') +
      '? This updates contracts and dead cap for every team involved.'
    if (!window.confirm(msg)) return
    setBusy('apply'); setError(null)
    try {
      const r: ApplyResult = await callSync({ action: 'apply', expectedTransactionIds: plan.transactions.map(t => t.id), bonusCap: entries })
      setResult(r)
      setPlan(null)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(null) }
  }

  const name = (id: string) => plan?.owners[id] ?? id
  const blocked = plan?.transactions.find(t => t.issues.length)
  const trades = plan?.transactions.filter(t => t.type === 'trade' && tradeOwners(t).length >= 2) ?? []

  return (
    <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-emerald-900">Sleeper Roster Sync</h2>
          <p className="text-sm text-emerald-700 mt-1">
            Checks Sleeper for new trades, drops and pickups. Nothing changes until you review and apply.
          </p>
          <p className="text-xs text-emerald-600 mt-2">
            Last applied: {lastSync ? new Date(lastSync).toLocaleString() : 'never'}
          </p>
        </div>
        <button
          onClick={preview}
          disabled={busy !== null}
          className="px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50 font-medium whitespace-nowrap"
        >
          {busy === 'preview' ? 'Checking…' : 'Check Sleeper'}
        </button>
      </div>

      {error && <div className="mt-4 p-3 rounded-lg bg-red-100 text-red-800 text-sm">{error}</div>}

      {result && (
        <div className={`mt-4 p-3 rounded-lg text-sm ${result.errors.length || result.stoppedAt ? 'bg-amber-100 text-amber-900' : 'bg-white text-gray-800'}`}>
          Applied {result.applied.length} Sleeper move{result.applied.length === 1 ? '' : 's'}
          {result.bonusCapRows ? ` and ${result.bonusCapRows} bonus cap entries` : ''}.
          {result.stoppedAt && <div>Stopped at a move that needs attention ({result.stoppedAt}). Check Sleeper again.</div>}
          {result.errors.map((e, i) => <div key={i} className="text-red-700">{e}</div>)}
        </div>
      )}

      {plan && (
        <div className="mt-4 space-y-4">
          {plan.transactions.length === 0 ? (
            <div className="p-3 rounded-lg bg-white text-sm text-gray-700">Up to date — no new Sleeper moves for {plan.season}.</div>
          ) : (
            <>
              <div className="text-sm text-gray-700">
                <b>{plan.transactions.length}</b> new Sleeper move{plan.transactions.length === 1 ? '' : 's'} for {plan.season}.
                Pickups come in at $0 with no contract years. Drops charge 40% dead cap from {plan.season + 1} on, never this season.
              </div>

              <div className="bg-white rounded-lg border border-gray-200 divide-y divide-gray-100 max-h-96 overflow-y-auto text-sm">
                {plan.transactions.map(t => (
                  <div key={t.id} className="px-3 py-2">
                    <div className="text-xs text-gray-400">Week {t.week} · {new Date(t.at).toLocaleDateString()} · {t.type.replace('_', ' ')}</div>
                    {t.changes.map((c, i) => (
                      <div key={i} className="text-gray-800">
                        {c.kind === 'trade' && <>🔁 <b>{c.playerName}</b> {name(c.fromOwnerId)} → {name(c.toOwnerId)} <span className="text-gray-500">(${c.salary}, {c.yearsRemaining} yr left)</span></>}
                        {c.kind === 'drop' && <>➖ <b>{c.playerName}</b> dropped by {name(c.ownerId)} <span className="text-gray-500">(${c.salary})</span>{' '}
                          {c.deadCap
                            ? <span className="text-amber-700">→ ${c.deadCap.amountPerYear}/yr dead cap {c.deadCap.firstSeason}{c.deadCap.lastSeason > c.deadCap.firstSeason ? `–${c.deadCap.lastSeason}` : ''}</span>
                            : <span className="text-gray-400">→ no dead cap</span>}</>}
                        {c.kind === 'pickup' && <>➕ <b>{c.playerName}</b> ({c.position}) to {name(c.ownerId)} <span className="text-gray-500">as free agent{c.faab != null ? `, $${c.faab} FAAB` : ''}{c.playerId ? '' : ' · new to app'}</span></>}
                      </div>
                    ))}
                    {t.notes.map((n, i) => <div key={i} className="text-xs text-gray-500">{n}</div>)}
                    {t.issues.map((n, i) => <div key={i} className="text-xs text-red-700 font-medium">⚠️ {n}</div>)}
                  </div>
                ))}
              </div>

              {trades.length > 0 && (
                <div className="bg-white rounded-lg border border-gray-200 p-3 space-y-3">
                  <div className="text-sm font-medium text-gray-900">Bonus cap in these trades</div>
                  <div className="text-xs text-gray-500">From the league chat. Leave blank if none. Only {futureYears[0]} and later can be traded.</div>
                  {trades.map(t => {
                    const owners = tradeOwners(t)
                    const b = bonus[t.id] ?? { payer: '', receiver: '', amounts: {} }
                    const set = (patch: Partial<BonusDraft>) => setBonus(s => ({ ...s, [t.id]: { ...b, ...patch } }))
                    const players = t.changes.filter(c => c.kind === 'trade').map(c => c.playerName).join(', ')
                    return (
                      <div key={t.id} className="border-t border-gray-100 pt-2">
                        <div className="text-xs text-gray-600 mb-1">Week {t.week}: {owners.map(name).join(' ↔ ')} · {players}</div>
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <select value={b.payer} onChange={e => set({ payer: e.target.value, receiver: owners.length === 2 ? owners.find(o => o !== e.target.value)! : b.receiver })}
                            className="border border-gray-300 rounded px-2 py-1">
                            <option value="">No bonus cap</option>
                            {owners.map(o => <option key={o} value={o}>{name(o)} pays</option>)}
                          </select>
                          {b.payer && owners.length > 2 && (
                            <select value={b.receiver} onChange={e => set({ receiver: e.target.value })} className="border border-gray-300 rounded px-2 py-1">
                              <option value="">to…</option>
                              {owners.filter(o => o !== b.payer).map(o => <option key={o} value={o}>{name(o)}</option>)}
                            </select>
                          )}
                          {b.payer && owners.length === 2 && <span className="text-gray-600">→ {name(b.receiver)}</span>}
                          {b.payer && futureYears.map(y => (
                            <label key={y} className="flex items-center gap-1 text-gray-600">
                              {y} $<input type="number" min={0} value={b.amounts[y] ?? ''} onChange={e => set({ amounts: { ...b.amounts, [y]: e.target.value } })}
                                className="w-14 border border-gray-300 rounded px-1 py-1" />
                            </label>
                          ))}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              {plan.rosterMismatches.length > 0 && (
                <div className="p-3 rounded-lg bg-amber-100 text-amber-900 text-sm">
                  <div className="font-medium">After these moves, the app still won't match Sleeper:</div>
                  {plan.rosterMismatches.map((m, i) => <div key={i}>{m}</div>)}
                </div>
              )}

              {blocked && (
                <div className="p-3 rounded-lg bg-red-100 text-red-800 text-sm">
                  Applying will stop at the Week {blocked.week} move marked ⚠️. Moves before it will still be applied.
                </div>
              )}

              <button
                onClick={apply}
                disabled={busy !== null}
                className="px-4 py-2 bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 disabled:opacity-50 font-medium"
              >
                {busy === 'apply' ? 'Applying…' : `Apply ${plan.transactions.length} move${plan.transactions.length === 1 ? '' : 's'}`}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
