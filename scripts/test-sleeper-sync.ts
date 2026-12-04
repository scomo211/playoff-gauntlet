/**
 * Test script to verify Sleeper sync logic
 * Run with: npx tsx scripts/test-sleeper-sync.ts
 *
 * This does a DRY RUN - it won't modify the database
 */

import { createClient } from '@supabase/supabase-js'

const LEAGUE_ID = '1257102944021520384'

// Using anon key for read-only dry run
const supabase = createClient(
  'https://ljwzxhtsbsarqwvclckm.supabase.co',
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imxqd3p4aHRzYnNhcnF3dmNsY2ttIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njc2MzIxNTQsImV4cCI6MjA4MzIwODE1NH0.9TmGZ0mXLr74pwVB6rk7v-Bna84ZMk4JNTvo_JRFaJE'
)

interface SleeperTransaction {
  transaction_id: string
  type: 'trade' | 'waiver' | 'free_agent'
  status: 'complete' | 'failed'
  adds: Record<string, number> | null
  drops: Record<string, number> | null
  roster_ids: number[]
  created: number
  status_updated: number
  settings?: { waiver_bid?: number } | null
  leg: number
}

async function main() {
  console.log('🔍 Testing Sleeper Sync Logic\n')
  console.log('=' .repeat(60))

  // 1. Fetch roster -> owner mapping from Sleeper
  console.log('\n📋 Fetching roster mappings from Sleeper...')
  const rosterRes = await fetch(`https://api.sleeper.app/v1/league/${LEAGUE_ID}/rosters`)
  const rosters = await rosterRes.json()

  const rosterToSleeperId: Record<number, string> = {}
  for (const r of rosters) {
    rosterToSleeperId[r.roster_id] = r.owner_id
  }
  console.log(`   Found ${Object.keys(rosterToSleeperId).length} rosters`)

  // 2. Fetch our owner mapping from database
  console.log('\n📋 Fetching owner mappings from database...')
  const { data: owners } = await supabase
    .from('salarycap_owners')
    .select('id, owner_name, sleeper_user_id')

  const sleeperToOwner: Record<string, { id: string; name: string }> = {}
  for (const o of owners || []) {
    sleeperToOwner[o.sleeper_user_id] = { id: o.id, name: o.owner_name }
  }
  console.log(`   Found ${Object.keys(sleeperToOwner).length} owners`)

  // Build roster -> owner name for display
  const rosterToOwnerName: Record<number, string> = {}
  for (const [rosterId, sleeperId] of Object.entries(rosterToSleeperId)) {
    const owner = sleeperToOwner[sleeperId]
    rosterToOwnerName[Number(rosterId)] = owner?.name || `Unknown (${sleeperId})`
  }

  // 3. Fetch player mapping from database
  console.log('\n📋 Fetching player mappings from database...')
  const { data: players } = await supabase
    .from('salarycap_players')
    .select('id, sleeper_player_id, name, position')

  const sleeperToPlayer: Record<string, { id: string; name: string; position: string }> = {}
  for (const p of players || []) {
    sleeperToPlayer[p.sleeper_player_id] = { id: p.id, name: p.name, position: p.position }
  }
  console.log(`   Found ${Object.keys(sleeperToPlayer).length} players`)

  // 4. Fetch contracts to check existing
  console.log('\n📋 Fetching existing contracts...')
  const { data: contracts } = await supabase
    .from('salarycap_contracts')
    .select('id, player_id, owner_id, contract_status, salary, years_remaining')

  const contractByPlayer: Record<string, typeof contracts[0]> = {}
  for (const c of contracts || []) {
    contractByPlayer[c.player_id] = c
  }
  console.log(`   Found ${contracts?.length || 0} contracts`)

  // 5. Process each week
  console.log('\n' + '=' .repeat(60))
  console.log('TRANSACTION ANALYSIS (DRY RUN)')
  console.log('=' .repeat(60))

  let totalTrades = 0
  let totalPickups = 0
  let totalDrops = 0
  let unknownPlayers: string[] = []

  for (let week = 1; week <= 18; week++) {
    const txRes = await fetch(`https://api.sleeper.app/v1/league/${LEAGUE_ID}/transactions/${week}`)
    const transactions: SleeperTransaction[] = await txRes.json()

    const completed = transactions.filter(t => t.status === 'complete')
    if (completed.length === 0) continue

    console.log(`\n📅 WEEK ${week} (${completed.length} transactions)`)
    console.log('-'.repeat(50))

    for (const tx of completed) {
      const adds = tx.adds || {}
      const drops = tx.drops || {}

      if (tx.type === 'trade') {
        totalTrades++
        console.log(`\n  🔄 TRADE between rosters ${tx.roster_ids.join(' ↔ ')}`)

        for (const [playerId, toRoster] of Object.entries(adds)) {
          const fromRoster = drops[playerId]
          const player = sleeperToPlayer[playerId]
          const fromOwner = rosterToOwnerName[fromRoster]
          const toOwner = rosterToOwnerName[toRoster]

          if (player) {
            const contract = contractByPlayer[player.id]
            const contractInfo = contract
              ? `[${contract.contract_status} $${contract.salary}/${contract.years_remaining}yr]`
              : '[NO CONTRACT]'

            console.log(`     ${player.position} ${player.name} ${contractInfo}`)
            console.log(`        ${fromOwner} → ${toOwner}`)

            if (contract) {
              console.log(`        ACTION: Update contract owner_id`)
            } else {
              console.log(`        ACTION: ⚠️ No contract to update`)
            }
          } else {
            unknownPlayers.push(playerId)
            console.log(`     ❓ Unknown player ${playerId}`)
          }
        }

      } else {
        // Waiver or Free Agent pickup
        const type = tx.type === 'waiver' ? '📥 WAIVER' : '📥 FREE AGENT'
        const bid = tx.settings?.waiver_bid ? ` ($${tx.settings.waiver_bid} FAAB)` : ''

        for (const [playerId, rosterId] of Object.entries(adds)) {
          totalPickups++
          const player = sleeperToPlayer[playerId]
          const owner = rosterToOwnerName[rosterId]

          if (player) {
            const contract = contractByPlayer[player.id]
            console.log(`\n  ${type}${bid}: ${player.position} ${player.name}`)
            console.log(`     To: ${owner}`)

            if (contract) {
              console.log(`     Existing contract: ${contract.contract_status} $${contract.salary}/${contract.years_remaining}yr`)
              console.log(`     ACTION: ⚠️ Player has existing contract`)
            } else {
              console.log(`     ACTION: Create free_agent_pickup contract`)
            }
          } else {
            unknownPlayers.push(playerId)
            console.log(`\n  ${type}: ❓ Unknown player ${playerId} to ${owner}`)
          }
        }

        // Process drops that aren't part of a swap
        for (const [playerId, rosterId] of Object.entries(drops)) {
          if (adds[playerId]) continue  // Part of a swap

          totalDrops++
          const player = sleeperToPlayer[playerId]
          const owner = rosterToOwnerName[rosterId]

          if (player) {
            const contract = contractByPlayer[player.id]
            console.log(`\n  🗑️ DROP: ${player.position} ${player.name}`)
            console.log(`     From: ${owner}`)

            if (contract) {
              if (contract.contract_status === 'free_agent_pickup') {
                console.log(`     Contract: free_agent_pickup (no cap impact)`)
                console.log(`     ACTION: Delete contract`)
              } else {
                console.log(`     Contract: ${contract.contract_status} $${contract.salary}/${contract.years_remaining}yr`)
                console.log(`     ACTION: Mark as dropped_mid_season for dead cap`)
              }
            } else {
              console.log(`     ACTION: No contract to update`)
            }
          }
        }
      }
    }
  }

  // Summary
  console.log('\n' + '=' .repeat(60))
  console.log('SUMMARY')
  console.log('=' .repeat(60))
  console.log(`\n  Total Trades: ${totalTrades}`)
  console.log(`  Total Pickups: ${totalPickups}`)
  console.log(`  Total Drops: ${totalDrops}`)

  if (unknownPlayers.length > 0) {
    console.log(`\n  ⚠️ Unknown players (not in database): ${[...new Set(unknownPlayers)].length}`)
    console.log(`     These may need to be synced from Sleeper player database`)
  }

  console.log('\n✅ Dry run complete. No database changes made.')
}

main().catch(console.error)
