/**
 * Sleeper → salary cap sync (v2).
 *
 * Replays this season's Sleeper transactions, in order, on top of our
 * contracts. Sleeper is the source of truth for WHO is on a roster; this
 * module applies the league's contract rules to each move:
 *
 *   trade                  contract moves to the new owner unchanged
 *   drop (waiver/FA/comm.) contract removed; 40% dead cap per season for the
 *                          contract's seasons AFTER the current one, stored in
 *                          salarycap_deferred_dead_cap (never hits this season)
 *   pickup                 active contract, $0, 0 years, acquisition_type 'free_agent'
 *   bonus cap (trades)     entered by the commissioner; future seasons only
 *
 * buildPlan() writes nothing. applyPlan() rebuilds the plan and writes it,
 * marking each Sleeper transaction processed so it is never applied twice.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

const SLEEPER = 'https://api.sleeper.app/v1'
export const DEAD_CAP_RATE = 0.4

// ---------- types ----------

interface SleeperTx {
  transaction_id: string
  type: 'trade' | 'waiver' | 'free_agent' | 'commissioner'
  status: string
  leg: number
  created: number
  status_updated?: number
  adds: Record<string, number> | null
  drops: Record<string, number> | null
  settings?: { waiver_bid?: number } | null
}

interface Contract {
  id: string | null // null = created by this plan
  player_id: string
  owner_id: string
  salary: number
  years_total: number
  years_remaining: number
  acquisition_type: string
  acquisition_year: number
  contract_status: string
}

interface Player { id: string; name: string; position: string; sleeper_player_id: string }

export interface DeadCap { amountPerYear: number; firstSeason: number; lastSeason: number; total: number }

export type Change =
  | { kind: 'trade'; playerId: string; playerName: string; fromOwnerId: string; toOwnerId: string; contractId: string | null; salary: number; yearsRemaining: number }
  | { kind: 'drop'; playerId: string; playerName: string; ownerId: string; contractId: string | null; salary: number; acquisitionType: string; acquisitionYear: number; yearsTotal: number; deadCap: DeadCap | null }
  | { kind: 'pickup'; playerId: string | null; sleeperPlayerId: string; playerName: string; position: string; ownerId: string; via: string; faab: number | null; existingContractId: string | null }

export interface PlannedTx {
  id: string
  type: SleeperTx['type']
  week: number
  at: string
  changes: Change[]
  issues: string[] // block applying this transaction and everything after it
  notes: string[]  // informational only
}

export interface SyncPlan {
  season: number
  leagueId: string
  transactions: PlannedTx[]
  alreadyProcessed: number
  rosterMismatches: string[]
  owners: Record<string, string> // owner id -> name
}

export interface BonusCapEntry {
  sleeperTransactionId: string
  payerOwnerId: string
  receiverOwnerId: string
  amounts: Record<string, number> // season -> dollars, e.g. { "2027": 3 }
}

// ---------- helpers ----------

const getJson = async (path: string) => {
  const r = await fetch(`${SLEEPER}/${path}`)
  if (!r.ok) throw new Error(`Sleeper ${path} → HTTP ${r.status}`)
  return r.json()
}

/** Dead cap for dropping `c` during `season`: only seasons after it count. */
export function deadCapForInSeasonDrop(c: Pick<Contract, 'salary' | 'acquisition_year' | 'years_total'>, season: number): DeadCap | null {
  const lastSeason = c.acquisition_year + c.years_total - 1
  const firstSeason = season + 1
  if (c.salary <= 0 || lastSeason < firstSeason) return null
  const amountPerYear = Math.ceil(c.salary * DEAD_CAP_RATE)
  return { amountPerYear, firstSeason, lastSeason, total: amountPerYear * (lastSeason - season) }
}

let sleeperPlayersCache: Record<string, any> | null = null
async function sleeperPlayer(id: string) {
  if (!sleeperPlayersCache) sleeperPlayersCache = await getJson('players/nfl')
  return sleeperPlayersCache![id] ?? null
}

// ---------- plan ----------

/**
 * Commissioner rulings for drops where Sleeper and the app disagree on who the player is.
 * Keyed by Sleeper transaction id → { Sleeper id dropped in Sleeper : Sleeper id of the app contract to release }.
 */
export const DROP_OVERRIDES: Record<string, Record<string, string>> = {
  // 2026 wk 3: Brad dropped Denzel Mims (6849) in Sleeper; the app had his Marvin Mims (9494) contract.
  // Commissioner ruling 2026-12-03: treat as Brad dropping his Marvin Mims contract.
  '1408600473136570368': { '6849': '9494' },
}

export async function buildPlan(sb: SupabaseClient): Promise<SyncPlan> {
  const { data: settings, error: sErr } = await sb.from('salarycap_settings').select('current_season, sleeper_league_id').eq('id', 1).single()
  if (sErr || !settings) throw new Error(`settings: ${sErr?.message}`)
  const season: number = settings.current_season
  const leagueId: string = settings.sleeper_league_id

  const league = await getJson(`league/${leagueId}`)
  if (String(league.season) !== String(season)) {
    throw new Error(`Sleeper league ${leagueId} is the ${league.season} league, but the app season is ${season}. Update salarycap_settings.sleeper_league_id.`)
  }

  const [rosters, ownersRes, playersRes, contractsRes, processedRes] = await Promise.all([
    getJson(`league/${leagueId}/rosters`) as Promise<{ roster_id: number; owner_id: string; players: string[] | null }[]>,
    sb.from('salarycap_owners').select('id, owner_name, sleeper_user_id'),
    sb.from('salarycap_players').select('id, name, position, sleeper_player_id'),
    sb.from('salarycap_contracts').select('id, player_id, owner_id, salary, years_total, years_remaining, acquisition_type, acquisition_year, contract_status'),
    sb.from('salarycap_sleeper_transactions').select('sleeper_transaction_id').eq('season', season),
  ])
  for (const r of [ownersRes, playersRes, contractsRes, processedRes]) if (r.error) throw new Error(r.error.message)

  const owners = ownersRes.data!
  const ownerName: Record<string, string> = Object.fromEntries(owners.map(o => [o.id, o.owner_name]))
  const ownerBySleeperUser = new Map(owners.map(o => [o.sleeper_user_id, o.id]))
  const ownerByRoster = new Map<number, string>()
  for (const r of rosters) { const o = ownerBySleeperUser.get(r.owner_id); if (o) ownerByRoster.set(r.roster_id, o) }

  const players = playersRes.data as Player[]
  const playerBySleeper = new Map(players.map(p => [p.sleeper_player_id, p]))
  const playerById = new Map(players.map(p => [p.id, p]))

  // Simulated contract state, keyed by player id (player_id is UNIQUE)
  const sim = new Map<string, Contract>()
  for (const c of contractsRes.data as Contract[]) sim.set(c.player_id, { ...c })
  const isRostered = (c: Contract | undefined) => !!c && c.contract_status === 'active'

  const processed = new Set(processedRes.data!.map(r => r.sleeper_transaction_id))

  const all: SleeperTx[] = []
  for (let w = 0; w <= 18; w++) {
    const txs = await getJson(`league/${leagueId}/transactions/${w}`)
    if (Array.isArray(txs)) all.push(...txs)
  }
  const complete = all
    .filter(t => t.status === 'complete')
    .sort((a, b) => (a.status_updated ?? a.created) - (b.status_updated ?? b.created))
  const todo = complete.filter(t => !processed.has(t.transaction_id))

  const planned: PlannedTx[] = []
  for (const tx of todo) {
    const p: PlannedTx = {
      id: tx.transaction_id, type: tx.type, week: tx.leg,
      at: new Date(tx.status_updated ?? tx.created).toISOString(), changes: [], issues: [], notes: [],
    }
    const name = (sid: string) => playerBySleeper.get(sid)?.name ?? `Sleeper player ${sid}`

    if (tx.type === 'trade') {
      for (const [sid, rid] of Object.entries(tx.adds ?? {})) {
        const to = ownerByRoster.get(rid)
        const player = playerBySleeper.get(sid)
        const c = player ? sim.get(player.id) : undefined
        if (!to) { p.issues.push(`${name(sid)}: unknown Sleeper roster ${rid}`); continue }
        if (!player || !isRostered(c)) { p.issues.push(`${name(sid)} was traded but has no contract in the app`); continue }
        if (c!.owner_id === to) continue
        p.changes.push({ kind: 'trade', playerId: player.id, playerName: player.name, fromOwnerId: c!.owner_id, toOwnerId: to, contractId: c!.id, salary: c!.salary, yearsRemaining: c!.years_remaining })
        c!.owner_id = to
      }
    } else {
      for (const [droppedSid, rid] of Object.entries(tx.drops ?? {})) {
        const sid = DROP_OVERRIDES[tx.transaction_id]?.[droppedSid] ?? droppedSid
        if (sid !== droppedSid) p.notes.push(`Commissioner ruling: Sleeper drop of ${name(droppedSid)} releases the ${name(sid)} contract`)
        const from = ownerByRoster.get(rid)
        const player = playerBySleeper.get(sid)
        const c = player ? sim.get(player.id) : undefined
        if (!player || !isRostered(c)) { p.notes.push(`${name(sid)} was dropped but had no contract in the app — nothing to do`); continue }
        if (c!.owner_id !== from) { p.issues.push(`${player.name} was dropped by ${ownerName[from ?? ''] ?? rid} but the app has them on ${ownerName[c!.owner_id]}`); continue }
        p.changes.push({
          kind: 'drop', playerId: player.id, playerName: player.name, ownerId: c!.owner_id, contractId: c!.id,
          salary: c!.salary, acquisitionType: c!.acquisition_type, acquisitionYear: c!.acquisition_year, yearsTotal: c!.years_total,
          deadCap: deadCapForInSeasonDrop(c!, season),
        })
        sim.delete(player.id)
      }
      for (const [sid, rid] of Object.entries(tx.adds ?? {})) {
        const to = ownerByRoster.get(rid)
        if (!to) { p.issues.push(`${name(sid)}: unknown Sleeper roster ${rid}`); continue }
        let player = playerBySleeper.get(sid)
        let position = player?.position ?? ''
        let pname = player?.name ?? ''
        if (!player) {
          const sp = await sleeperPlayer(sid)
          if (!sp) { p.issues.push(`Sleeper player ${sid} not found in Sleeper's player list`); continue }
          pname = sp.full_name ?? `${sp.first_name} ${sp.last_name}`
          position = sp.position ?? 'UNK'
        }
        const existing = player ? sim.get(player.id) : undefined
        if (isRostered(existing) && existing!.owner_id === to) { p.notes.push(`${pname} is already on ${ownerName[to]} in the app — nothing to do`); continue }
        if (isRostered(existing)) { p.issues.push(`${pname} was picked up by ${ownerName[to]} but the app still has them on ${ownerName[existing!.owner_id]}`); continue }
        p.changes.push({
          kind: 'pickup', playerId: player?.id ?? null, sleeperPlayerId: sid, playerName: pname, position, ownerId: to,
          via: tx.type, faab: tx.settings?.waiver_bid ?? null, existingContractId: existing?.id ?? null,
        })
        const key = player?.id ?? `sleeper:${sid}`
        sim.set(key, { id: null, player_id: key, owner_id: to, salary: 0, years_total: 0, years_remaining: 0, acquisition_type: 'free_agent', acquisition_year: season, contract_status: 'active' })
        if (!player) playerBySleeper.set(sid, { id: key, name: pname, position, sleeper_player_id: sid })
      }
    }
    planned.push(p)
  }

  // After replaying everything, the app should match Sleeper exactly.
  const rosterMismatches: string[] = []
  const actual = new Map<string, string>() // player key -> owner id
  for (const r of rosters) {
    const o = ownerByRoster.get(r.roster_id); if (!o) continue
    for (const sid of r.players ?? []) {
      const key = playerBySleeper.get(sid)?.id ?? `sleeper:${sid}`
      actual.set(key, o)
    }
  }
  const pname = (key: string) => playerById.get(key)?.name ?? [...playerBySleeper.values()].find(p => p.id === key)?.name ?? key
  for (const [key, o] of actual) {
    const c = sim.get(key)
    if (!isRostered(c)) rosterMismatches.push(`${pname(key)} is on ${ownerName[o]} in Sleeper but has no contract in the app`)
    else if (c!.owner_id !== o) rosterMismatches.push(`${pname(key)} is on ${ownerName[o]} in Sleeper but ${ownerName[c!.owner_id]} in the app`)
  }
  for (const [key, c] of sim) {
    if (isRostered(c) && !actual.has(key)) rosterMismatches.push(`${pname(key)} has a contract with ${ownerName[c.owner_id]} but isn't on any Sleeper roster`)
  }

  return { season, leagueId, transactions: planned, alreadyProcessed: processed.size, rosterMismatches, owners: ownerName }
}

// ---------- apply ----------

export interface ApplyResult {
  applied: string[]          // transaction ids
  stoppedAt: string | null   // transaction id with issues, if any
  errors: string[]
  bonusCapRows: number
}

export async function applyPlan(
  sb: SupabaseClient,
  opts: { expectedTransactionIds: string[]; bonusCap: BonusCapEntry[] },
): Promise<ApplyResult> {
  const plan = await buildPlan(sb)
  const ids = plan.transactions.map(t => t.id)
  if (ids.join(',') !== opts.expectedTransactionIds.join(',')) {
    throw new Error('Sleeper has changed since the preview. Preview again before applying.')
  }

  // Validate bonus cap up front: trades in this plan only, future seasons only.
  const tradeIds = new Set(plan.transactions.filter(t => t.type === 'trade').map(t => t.id))
  for (const b of opts.bonusCap) {
    if (!tradeIds.has(b.sleeperTransactionId)) throw new Error(`Bonus cap refers to ${b.sleeperTransactionId}, which is not a trade in this sync`)
    if (b.payerOwnerId === b.receiverOwnerId) throw new Error('Bonus cap payer and receiver must differ')
    for (const [yr, amt] of Object.entries(b.amounts)) {
      const y = Number(yr)
      if (!(y > plan.season && y <= 2030)) throw new Error(`Bonus cap can only cover ${plan.season + 1}–2030 (got ${yr})`)
      if (!(amt > 0)) throw new Error(`Bonus cap amounts must be positive (got ${amt} for ${yr})`)
    }
  }

  const result: ApplyResult = { applied: [], stoppedAt: null, errors: [], bonusCapRows: 0 }
  const must = <T extends { error: any }>(r: T, what: string) => { if (r.error) throw new Error(`${what}: ${r.error.message}`); return r }
  const now = () => new Date().toISOString()
  // Players new to the app get a real id when first picked up; later moves refer to them as "sleeper:<id>"
  const realId = new Map<string, string>()
  const resolve = (id: string) => realId.get(id) ?? id

  for (const tx of plan.transactions) {
    if (tx.issues.length) { result.stoppedAt = tx.id; break }
    try {
      for (const ch of tx.changes) {
        if (ch.kind === 'trade') {
          const pid = resolve(ch.playerId)
          must(await sb.from('salarycap_contracts').update({ owner_id: ch.toOwnerId, updated_at: now() }).eq('player_id', pid).eq('owner_id', ch.fromOwnerId), `trade ${ch.playerName}`)
          must(await sb.from('salarycap_transactions').insert({
            transaction_type: 'trade', player_id: pid, player_name: ch.playerName,
            from_owner_id: ch.fromOwnerId, to_owner_id: ch.toOwnerId, salary: ch.salary, years: ch.yearsRemaining,
            season: plan.season, notes: `Week ${tx.week} trade (Sleeper sync)`, sleeper_transaction_id: tx.id,
          }), `log trade ${ch.playerName}`)
        } else if (ch.kind === 'drop') {
          const pid = resolve(ch.playerId)
          if (ch.deadCap) {
            must(await sb.from('salarycap_deferred_dead_cap').insert({
              owner_id: ch.ownerId, player_id: pid, player_name: ch.playerName,
              amount_per_year: ch.deadCap.amountPerYear, first_season: ch.deadCap.firstSeason, last_season: ch.deadCap.lastSeason,
              original_salary: ch.salary, contract_acquisition_year: ch.acquisitionYear, contract_years_total: ch.yearsTotal,
              dropped_season: plan.season, dropped_week: tx.week, sleeper_transaction_id: tx.id,
            }), `dead cap ${ch.playerName}`)
          }
          must(await sb.from('salarycap_transactions').insert({
            transaction_type: 'cut', player_id: pid, player_name: ch.playerName,
            from_owner_id: ch.ownerId, to_owner_id: null, salary: ch.salary, dead_cap_amount: ch.deadCap?.total ?? 0,
            season: plan.season, sleeper_transaction_id: tx.id,
            notes: ch.deadCap
              ? `Week ${tx.week} drop: $${ch.deadCap.amountPerYear}/yr dead cap ${ch.deadCap.firstSeason}–${ch.deadCap.lastSeason} (Sleeper sync)`
              : `Week ${tx.week} drop: no dead cap (Sleeper sync)`,
          }), `log drop ${ch.playerName}`)
          must(await sb.from('salarycap_contracts').delete().eq('player_id', pid).eq('owner_id', ch.ownerId), `remove contract ${ch.playerName}`)
        } else {
          let playerId = ch.playerId
          if (!playerId || playerId.startsWith('sleeper:')) {
            const sp = await sleeperPlayer(ch.sleeperPlayerId)
            const ins = must(await sb.from('salarycap_players').upsert({
              sleeper_player_id: ch.sleeperPlayerId, name: ch.playerName, position: ch.position,
              nfl_team: sp?.team ?? null, is_active: true,
            }, { onConflict: 'sleeper_player_id' }).select('id').single(), `add player ${ch.playerName}`)
            playerId = ins.data!.id
            realId.set(`sleeper:${ch.sleeperPlayerId}`, playerId!)
          }
          const contract = {
            player_id: playerId, owner_id: ch.ownerId, salary: 0, years_total: 0, years_remaining: 0,
            acquisition_type: 'free_agent', acquisition_year: plan.season, is_franchise_tagged: false,
            contract_status: 'active', offseason_decision: 'pending', dead_cap_if_cut: 0,
            notes: `Week ${tx.week} ${ch.via === 'waiver' ? `waiver claim${ch.faab != null ? ` ($${ch.faab} FAAB)` : ''}` : 'free agent pickup'}`,
            updated_at: now(),
          }
          // player_id is UNIQUE: reuse a leftover row (e.g. an old expired contract) if there is one
          const { data: leftover } = await sb.from('salarycap_contracts').select('id').eq('player_id', playerId).maybeSingle()
          if (leftover) must(await sb.from('salarycap_contracts').update(contract).eq('id', leftover.id), `pickup ${ch.playerName}`)
          else must(await sb.from('salarycap_contracts').insert(contract), `pickup ${ch.playerName}`)
          must(await sb.from('salarycap_transactions').insert({
            transaction_type: 'sign', player_id: playerId, player_name: ch.playerName, from_owner_id: null, to_owner_id: ch.ownerId,
            salary: 0, years: 0, season: plan.season, notes: `${contract.notes} (Sleeper sync)`, sleeper_transaction_id: tx.id,
          }), `log pickup ${ch.playerName}`)
        }
      }

      for (const b of opts.bonusCap.filter(b => b.sleeperTransactionId === tx.id)) {
        const cols = (sign: number) => Object.fromEntries(Object.entries(b.amounts).map(([y, a]) => [`amount_${y}`, sign * a]))
        must(await sb.from('salarycap_bonus_cap').insert([
          { owner_id: b.payerOwnerId, corresponding_owner_id: b.receiverOwnerId, corresponding_owner_name: plan.owners[b.receiverOwnerId] ?? '', trade_year: plan.season, sleeper_transaction_id: tx.id, ...cols(-1) },
          { owner_id: b.receiverOwnerId, corresponding_owner_id: b.payerOwnerId, corresponding_owner_name: plan.owners[b.payerOwnerId] ?? '', trade_year: plan.season, sleeper_transaction_id: tx.id, ...cols(1) },
        ]), 'bonus cap')
        result.bonusCapRows += 2
      }

      must(await sb.from('salarycap_sleeper_transactions').insert({
        sleeper_transaction_id: tx.id, transaction_type: tx.type, week: tx.week, season: plan.season,
        raw_data: { changes: tx.changes },
      }), 'mark processed')
      result.applied.push(tx.id)
    } catch (e) {
      result.errors.push(`${tx.type} week ${tx.week} (${tx.id}): ${e instanceof Error ? e.message : String(e)}`)
      result.stoppedAt = tx.id
      break
    }
  }

  await sb.from('salarycap_sync_log').insert({
    sync_type: 'sleeper_sync_v2', season: plan.season, week: plan.transactions[plan.transactions.length - 1]?.week ?? null,
    result: { applied: result.applied.length, stoppedAt: result.stoppedAt, errors: result.errors, bonusCapRows: result.bonusCapRows },
  })
  return result
}
