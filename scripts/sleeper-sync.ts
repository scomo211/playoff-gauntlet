/**
 * Run the Sleeper sync from the command line (service role).
 *
 *   npx tsx scripts/sleeper-sync.ts                      # preview only, writes nothing
 *   npx tsx scripts/sleeper-sync.ts --apply bonus.json   # apply, with bonus cap entries
 *
 * bonus.json: [{ "trade": "<sleeper transaction id>", "payer": "Tim Meyers",
 *               "receiver": "Nick Meyer", "amounts": { "2027": 3, "2028": 3 } }]
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync } from 'fs'
import { buildPlan, applyPlan, type BonusCapEntry } from '../api/_lib/sleeperSync.js'

for (const f of ['.env', '.env.local']) if (existsSync(f)) for (const l of readFileSync(f, 'utf-8').split('\n')) {
  const m = l.match(/^([^=]+)=(.*)$/); if (m) { let v = m[2].trim(); if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1); process.env[m[1].trim()] = v }
}
const sb = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

const plan = await buildPlan(sb)
const who = (id: string) => plan.owners[id] ?? id
const counts = { trade: 0, drop: 0, pickup: 0 }
let deadCapTotal = 0

console.log(`Season ${plan.season} · league ${plan.leagueId} · already processed: ${plan.alreadyProcessed} · to process: ${plan.transactions.length}\n`)
for (const t of plan.transactions) {
  const head = `Wk ${String(t.week).padStart(2)} ${t.at.slice(0, 10)} ${t.type.padEnd(12)} ${t.id}`
  console.log(head)
  for (const c of t.changes) {
    counts[c.kind]++
    if (c.kind === 'trade') console.log(`    TRADE   ${c.playerName}: ${who(c.fromOwnerId)} → ${who(c.toOwnerId)} ($${c.salary}, ${c.yearsRemaining}y left)`)
    if (c.kind === 'drop') {
      deadCapTotal += c.deadCap?.total ?? 0
      console.log(`    DROP    ${c.playerName} from ${who(c.ownerId)} ($${c.salary}, ${c.acquisitionType} ${c.acquisitionYear}/${c.yearsTotal}y)` +
        (c.deadCap ? ` → dead cap $${c.deadCap.amountPerYear}/yr ${c.deadCap.firstSeason}–${c.deadCap.lastSeason} ($${c.deadCap.total})` : ' → no dead cap'))
    }
    if (c.kind === 'pickup') console.log(`    PICKUP  ${c.playerName} (${c.position}) to ${who(c.ownerId)} via ${c.via}${c.faab != null ? ` $${c.faab} FAAB` : ''}${c.playerId ? '' : ' [new player]'}`)
  }
  for (const n of t.notes) console.log(`    note    ${n}`)
  for (const i of t.issues) console.log(`    ⚠️ ISSUE ${i}`)
}
console.log(`\nTotals: ${counts.trade} trade moves, ${counts.drop} drops, ${counts.pickup} pickups, $${deadCapTotal} future dead cap`)
const blocked = plan.transactions.find(t => t.issues.length)
console.log(blocked ? `⚠️  Applying would stop at ${blocked.id} (week ${blocked.week})` : '✅ No blocking issues')
console.log(`Roster check after replay: ${plan.rosterMismatches.length ? plan.rosterMismatches.length + ' mismatches' : 'matches Sleeper exactly'}`)
plan.rosterMismatches.forEach(m => console.log('    ' + m))

const i = process.argv.indexOf('--apply')
if (i === -1) { console.log('\nPreview only. Nothing was written.'); process.exit(0) }

const byName = new Map(Object.entries(plan.owners).map(([id, n]) => [n.toLowerCase(), id]))
const raw: { trade: string; payer: string; receiver: string; amounts: Record<string, number> }[] =
  process.argv[i + 1] ? JSON.parse(readFileSync(process.argv[i + 1], 'utf-8')) : []
const bonusCap: BonusCapEntry[] = raw.map(b => {
  const payer = byName.get(b.payer.toLowerCase()), receiver = byName.get(b.receiver.toLowerCase())
  if (!payer || !receiver) throw new Error(`Unknown owner in bonus file: ${b.payer} / ${b.receiver}`)
  return { sleeperTransactionId: b.trade, payerOwnerId: payer, receiverOwnerId: receiver, amounts: b.amounts }
})
const res = await applyPlan(sb, { expectedTransactionIds: plan.transactions.map(t => t.id), bonusCap })
console.log(`\nApplied ${res.applied.length} transactions, ${res.bonusCapRows} bonus cap rows.`)
if (res.stoppedAt) console.log(`Stopped at ${res.stoppedAt}`)
res.errors.forEach(e => console.log('❌ ' + e))
