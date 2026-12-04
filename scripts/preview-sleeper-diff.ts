/**
 * READ-ONLY preview: compares current Sleeper rosters to active contracts
 * and lists what a sync would treat as pickups, trades and drops.
 * Writes nothing.
 *
 *   npx tsx scripts/preview-sleeper-diff.ts
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync } from 'fs'

for (const f of ['.env', '.env.local']) if (existsSync(f)) for (const l of readFileSync(f, 'utf-8').split('\n')) {
  const m = l.match(/^([^=]+)=(.*)$/); if (m) { let v = m[2].trim(); if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1); process.env[m[1].trim()] = v }
}
const sb = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

const { data: settings } = await sb.from('salarycap_settings').select('sleeper_league_id, current_season').single()
const season = settings!.current_season as number
const rosters: { owner_id: string; players: string[] | null }[] =
  await (await fetch(`https://api.sleeper.app/v1/league/${settings!.sleeper_league_id}/rosters`)).json()

const { data: owners } = await sb.from('salarycap_owners').select('id, owner_name, sleeper_user_id')
const { data: players } = await sb.from('salarycap_players').select('id, name, position, sleeper_player_id')
const { data: contracts } = await sb.from('salarycap_contracts')
  .select('id, player_id, owner_id, salary, years_total, years_remaining, acquisition_type, acquisition_year, contract_status')
  .eq('contract_status', 'active')

const ownerBySleeper = new Map(owners!.map(o => [o.sleeper_user_id, o]))
const ownerName = (id: string) => owners!.find(o => o.id === id)?.owner_name ?? id
const playerBySleeper = new Map(players!.map(p => [p.sleeper_player_id, p]))
const playerById = new Map(players!.map(p => [p.id, p]))
const contractByPlayer = new Map(contracts!.map(c => [c.player_id, c]))

const pickups: string[] = [], untracked: string[] = [], trades: string[] = [], drops: any[] = []
const onSleeper = new Map<string, string>() // our player id -> our owner id

for (const r of rosters) {
  const owner = ownerBySleeper.get(r.owner_id)
  if (!owner) { console.log('⚠️  Sleeper roster with unknown owner', r.owner_id); continue }
  for (const sid of r.players ?? []) {
    const p = playerBySleeper.get(sid)
    if (!p) { untracked.push(`${owner.owner_name}: sleeper id ${sid}`); continue }
    onSleeper.set(p.id, owner.id)
    const c = contractByPlayer.get(p.id)
    if (!c) pickups.push(`${owner.owner_name}: ${p.name} (${p.position})`)
    else if (c.owner_id !== owner.id) trades.push(`${p.name}: ${ownerName(c.owner_id)} → ${owner.owner_name} ($${c.salary}, ${c.years_remaining}y left)`)
  }
}
for (const c of contracts!) {
  if (!onSleeper.has(c.player_id)) {
    const p = playerById.get(c.player_id)
    const futureYears = Math.max(0, c.acquisition_year + c.years_total - 1 - season)
    drops.push({ owner: ownerName(c.owner_id), name: p?.name, salary: c.salary, yearsLeft: c.years_remaining, type: c.acquisition_type,
      deadCapYourRule: Math.ceil(c.salary * 0.4) * futureYears, deadCapCurrentCode: Math.ceil(c.salary * 0.4 * c.years_remaining) })
  }
}

console.log(`Sleeper rosters: ${rosters.length}, players on them: ${rosters.reduce((n, r) => n + (r.players?.length ?? 0), 0)}`)
console.log(`Active contracts: ${contracts!.length}\n`)
console.log(`PICKUPS (on Sleeper, no contract): ${pickups.length}`); pickups.forEach(x => console.log('  ' + x))
console.log(`\nTRADES (contract under a different owner): ${trades.length}`); trades.forEach(x => console.log('  ' + x))
console.log(`\nDROPS (contract, not on any Sleeper roster): ${drops.length}`)
drops.forEach(d => console.log(`  ${d.owner}: ${d.name} $${d.salary} ${d.yearsLeft}y left [${d.type}] dead cap → your rule $${d.deadCapYourRule} / current sync code $${d.deadCapCurrentCode}`))
console.log(`\nUNTRACKED (on Sleeper, not in our player table): ${untracked.length}`); untracked.slice(0, 15).forEach(x => console.log('  ' + x))
