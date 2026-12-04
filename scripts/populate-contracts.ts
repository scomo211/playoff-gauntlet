/**
 * Populate the salarycap_contracts table from:
 * 1. Snapshot data (kept contracts, franchise tags, signed FAs)
 * 2. Auction results
 *
 * Run with: npx tsx scripts/populate-contracts.ts
 */

import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'

// Use anon key for reading, service role for writing
const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imxqd3p4aHRzYnNhcnF3dmNsY2ttIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njc2MzIxNTQsImV4cCI6MjA4MzIwODE1NH0.9TmGZ0mXLr74pwVB6rk7v-Bna84ZMk4JNTvo_JRFaJE'
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

const supabase = createClient(
  'https://ljwzxhtsbsarqwvclckm.supabase.co',
  SERVICE_KEY || ANON_KEY
)

const canWrite = !!SERVICE_KEY

async function populate() {
  console.log('🚀 Populating contracts table...\n')

  // Check if service role key is available
  if (!canWrite) {
    console.log('⚠️  SUPABASE_SERVICE_ROLE_KEY not set (dry run mode)')
    console.log('   Run with: SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/populate-contracts.ts')
    console.log('\n   For now, showing what WOULD be created:\n')
  }

  // Load snapshot
  const snapshot = JSON.parse(
    readFileSync('snapshots/roster-snapshot-2026-08-19T15-57-02-445Z.json', 'utf-8')
  )

  const snapshotContracts = snapshot.tables.contracts
  const snapshotFAPickups = snapshot.tables.free_agent_pickups

  // 1. Kept contracts (active, kept, not tagged)
  const keptContracts = snapshotContracts.filter(
    (c: any) => c.contract_status === 'active' &&
                c.offseason_decision === 'keep' &&
                !c.is_franchise_tagged
  )
  console.log(`📋 Kept contracts: ${keptContracts.length}`)

  // 2. Franchise tagged (from expired contracts that got tagged)
  const taggedContracts = snapshotContracts.filter(
    (c: any) => c.is_franchise_tagged === true
  )
  console.log(`📋 Franchise tagged: ${taggedContracts.length}`)

  // 3. Signed FA pickups
  const signedFAs = snapshotFAPickups.filter(
    (p: any) => p.offseason_decision === 'sign'
  )
  console.log(`📋 Signed FAs: ${signedFAs.length}`)

  // 4. Auction results
  const { data: auctionResults } = await supabase
    .from('salarycap_auction_results')
    .select('*')

  console.log(`📋 Auction results: ${auctionResults?.length || 0}`)

  const total = keptContracts.length + taggedContracts.length + signedFAs.length + (auctionResults?.length || 0)
  console.log(`\n   TOTAL: ${total} (should be 288 = 24 × 12)`)

  if (!canWrite) {
    console.log('\n⚠️  DRY RUN - no changes made')
    console.log('\n   Sample kept contract:')
    console.log(JSON.stringify(keptContracts[0], null, 2))
    console.log('\n   Sample tagged contract:')
    console.log(JSON.stringify(taggedContracts[0], null, 2))
    console.log('\n   Sample signed FA:')
    console.log(JSON.stringify(signedFAs[0], null, 2))
    console.log('\n   Sample auction result:')
    console.log(JSON.stringify(auctionResults?.[0], null, 2))
    return
  }

  // Build contracts to insert
  const contractsToInsert: any[] = []

  // 1. Kept contracts
  for (const c of keptContracts) {
    contractsToInsert.push({
      player_id: c.player_id,
      owner_id: c.owner_id,
      salary: c.salary,
      years_total: c.years_total,
      years_remaining: c.years_remaining - 1, // Decrement for new season
      acquisition_type: c.acquisition_type,
      acquisition_year: c.acquisition_year,
      is_franchise_tagged: false,
      contract_status: 'active',
      offseason_decision: 'pending',
      dead_cap_if_cut: Math.ceil(c.salary * 0.4 * (c.years_remaining - 1)),
    })
  }

  // 2. Franchise tagged contracts
  for (const c of taggedContracts) {
    contractsToInsert.push({
      player_id: c.player_id,
      owner_id: c.owner_id,
      salary: c.salary,
      years_total: 1,
      years_remaining: 1,
      acquisition_type: 'franchise_tag',
      acquisition_year: 2026,
      is_franchise_tagged: true,
      contract_status: 'active',
      offseason_decision: 'pending',
      dead_cap_if_cut: 0,
    })
  }

  // 3. Signed FA pickups
  for (const fa of signedFAs) {
    contractsToInsert.push({
      player_id: fa.player_id,
      owner_id: fa.owner_id,
      salary: 5, // FA extension cost
      years_total: 1,
      years_remaining: 1,
      acquisition_type: 'fa_extension',
      acquisition_year: 2026,
      is_franchise_tagged: false,
      contract_status: 'active',
      offseason_decision: 'pending',
      dead_cap_if_cut: 0,
    })
  }

  // 4. Auction results (contract_years may be null)
  for (const ar of auctionResults || []) {
    const years = ar.contract_years || 1 // Default to 1 year if not set
    contractsToInsert.push({
      player_id: ar.player_id,
      owner_id: ar.winner_id,
      salary: ar.winning_bid,
      years_total: years,
      years_remaining: years,
      acquisition_type: 'auction',
      acquisition_year: 2026,
      is_franchise_tagged: false,
      contract_status: 'active',
      offseason_decision: 'pending',
      dead_cap_if_cut: Math.ceil(ar.winning_bid * 0.4 * years),
    })
  }

  console.log(`\n📤 Inserting ${contractsToInsert.length} contracts...`)

  // Clear existing contracts first
  const { error: deleteError } = await supabase
    .from('salarycap_contracts')
    .delete()
    .neq('id', '00000000-0000-0000-0000-000000000000') // Delete all

  if (deleteError) {
    console.error('Error clearing contracts:', deleteError)
    return
  }

  // Insert in batches
  const BATCH_SIZE = 50
  for (let i = 0; i < contractsToInsert.length; i += BATCH_SIZE) {
    const batch = contractsToInsert.slice(i, i + BATCH_SIZE)
    const { error } = await supabase.from('salarycap_contracts').insert(batch)
    if (error) {
      console.error(`Error inserting batch ${i / BATCH_SIZE + 1}:`, error)
    } else {
      console.log(`   Inserted batch ${i / BATCH_SIZE + 1} (${batch.length} contracts)`)
    }
  }

  console.log('\n✅ Done!')

  // Verify
  const { count } = await supabase
    .from('salarycap_contracts')
    .select('*', { count: 'exact', head: true })

  console.log(`\n   Total contracts in database: ${count}`)
}

populate().catch(console.error)
