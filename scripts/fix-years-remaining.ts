/**
 * Fix years_remaining on active contracts so it follows the league rule:
 *   a contract covers seasons acquisition_year .. acquisition_year + years_total - 1
 *   years_remaining (including the current season) = acquisition_year + years_total - current_season
 *
 * Dry run by default. Pass --apply to write. Always writes a backup snapshot first when applying.
 *   npx tsx scripts/fix-years-remaining.ts
 *   npx tsx scripts/fix-years-remaining.ts --apply
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync, writeFileSync } from 'fs'

for (const f of ['.env', '.env.local']) if (existsSync(f)) for (const l of readFileSync(f, 'utf-8').split('\n')) {
  const m = l.match(/^([^=]+)=(.*)$/); if (m) { let v = m[2].trim(); if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1); process.env[m[1].trim()] = v }
}
const sb = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const apply = process.argv.includes('--apply')

const { data: settings } = await sb.from('salarycap_settings').select('current_season').single()
const season = settings!.current_season as number

const { data: contracts, error } = await sb
  .from('salarycap_contracts')
  .select('*, player:salarycap_players(name), owner:salarycap_owners(owner_name)')
  .eq('contract_status', 'active')
if (error) throw error

const changes = contracts!
  .map((c: any) => ({ c, expected: c.acquisition_year + c.years_total - season }))
  .filter(({ c, expected }) => !c.is_franchise_tagged && expected !== c.years_remaining)

const bad = changes.filter(({ expected }) => expected < 1)
if (bad.length) {
  console.log('⚠️  These active contracts would end before this season — not touching them:')
  for (const { c, expected } of bad) console.log(`   ${c.player?.name} (${c.owner?.owner_name}) ${c.acquisition_year}/${c.years_total}y → ${expected}`)
}
const todo = changes.filter(({ expected }) => expected >= 1)

const summary: Record<string, number> = {}
for (const { c, expected } of todo) { const k = `${c.years_remaining} → ${expected}`; summary[k] = (summary[k] ?? 0) + 1 }
console.log(`Season ${season}. Active contracts: ${contracts!.length}. To fix: ${todo.length}`)
console.table(summary)
for (const { c, expected } of todo.filter(x => ['Matthew Golden', 'Jaxson Dart', 'Jalen Milroe', 'Puka Nacua'].includes(x.c.player?.name)))
  console.log(`   e.g. ${c.player.name}: drafted ${c.acquisition_year}, ${c.years_total}y → ends ${c.acquisition_year + c.years_total - 1}, years_remaining ${c.years_remaining} → ${expected}`)

if (!apply) { console.log('\nDry run only. Re-run with --apply to write.'); process.exit(0) }

const backup = `snapshots/contracts-before-years-fix-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
writeFileSync(backup, JSON.stringify(contracts, null, 2))
console.log(`\n💾 Backup written: ${backup}`)

let ok = 0
for (const { c, expected } of todo) {
  const { error } = await sb.from('salarycap_contracts')
    .update({ years_remaining: expected, updated_at: new Date().toISOString() })
    .eq('id', c.id).eq('years_remaining', c.years_remaining)
  if (error) console.log(`❌ ${c.player?.name}: ${error.message}`); else ok++
}
console.log(`✅ Updated ${ok}/${todo.length}`)
