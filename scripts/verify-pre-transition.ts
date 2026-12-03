/**
 * Pre-transition verification script
 * Checks contract data, roster counts, and cap data before moving to in-season
 *
 * Run with: npx tsx scripts/verify-pre-transition.ts
 */

import { createClient } from '@supabase/supabase-js'

const supabase = createClient(
  'https://ljwzxhtsbsarqwvclckm.supabase.co',
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imxqd3p4aHRzYnNhcnF3dmNsY2ttIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njc2MzIxNTQsImV4cCI6MjA4MzIwODE1NH0.9TmGZ0mXLr74pwVB6rk7v-Bna84ZMk4JNTvo_JRFaJE'
)

async function verify() {
  console.log('🔍 PRE-TRANSITION VERIFICATION\n')
  console.log('='.repeat(60))

  // 1. VERIFY CONTRACT DATA
  console.log('\n📋 1. CONTRACT DATA\n')

  // Check for contracts missing years
  const { data: missingYears } = await supabase
    .from('salarycap_contracts')
    .select(`
      id,
      salary,
      years_total,
      years_remaining,
      acquisition_type,
      player:salarycap_players(name, position)
    `)
    .or('years_total.eq.0,years_remaining.eq.0')

  if (missingYears && missingYears.length > 0) {
    console.log('⚠️  Contracts missing years (years_total=0 or years_remaining=0):')
    for (const c of missingYears) {
      console.log(`   - ${c.player?.name} (${c.player?.position}): $${c.salary}, ${c.years_total}/${c.years_remaining}yr, type: ${c.acquisition_type}`)
    }
  } else {
    console.log('✅ All contracts have years set')
  }

  // Count by acquisition type
  const { data: contracts } = await supabase
    .from('salarycap_contracts')
    .select('acquisition_type')

  const typeCounts: Record<string, number> = {}
  for (const c of contracts || []) {
    typeCounts[c.acquisition_type || 'unknown'] = (typeCounts[c.acquisition_type || 'unknown'] || 0) + 1
  }

  console.log('\n   Contract counts by acquisition type:')
  for (const [type, count] of Object.entries(typeCounts).sort((a, b) => b[1] - a[1])) {
    console.log(`   - ${type}: ${count}`)
  }
  console.log(`   TOTAL: ${contracts?.length || 0} contracts`)

  // 2. VERIFY ROSTER COUNTS
  console.log('\n' + '='.repeat(60))
  console.log('\n📋 2. ROSTER COUNTS\n')

  const { data: owners } = await supabase
    .from('salarycap_owners')
    .select('id, owner_name')
    .order('owner_name')

  const rosterCounts: { name: string; count: number }[] = []

  for (const owner of owners || []) {
    const { count } = await supabase
      .from('salarycap_contracts')
      .select('id', { count: 'exact', head: true })
      .eq('owner_id', owner.id)

    rosterCounts.push({ name: owner.owner_name, count: count || 0 })
  }

  const allCorrect = rosterCounts.every(r => r.count === 24)

  if (allCorrect) {
    console.log('✅ All 12 teams have exactly 24 players')
  } else {
    console.log('⚠️  Roster count issues:')
  }

  for (const r of rosterCounts.sort((a, b) => a.count - b.count)) {
    const status = r.count === 24 ? '✓' : r.count < 24 ? '⚠️ LOW' : '⚠️ HIGH'
    console.log(`   ${status} ${r.name}: ${r.count}/24`)
  }

  // 3. VERIFY DEAD CAP
  console.log('\n' + '='.repeat(60))
  console.log('\n📋 3. DEAD CAP\n')

  const { data: deadCap } = await supabase
    .from('salarycap_dead_cap')
    .select(`
      id,
      player_name,
      amount,
      years_remaining,
      owner:salarycap_owners(owner_name)
    `)

  if (deadCap && deadCap.length > 0) {
    console.log('   Dead cap entries:')

    // Group by owner
    const byOwner: Record<string, { entries: typeof deadCap; total: number }> = {}
    for (const dc of deadCap) {
      const ownerName = dc.owner?.owner_name || 'Unknown'
      if (!byOwner[ownerName]) {
        byOwner[ownerName] = { entries: [], total: 0 }
      }
      byOwner[ownerName].entries.push(dc)
      byOwner[ownerName].total += dc.amount
    }

    for (const [ownerName, data] of Object.entries(byOwner)) {
      console.log(`\n   ${ownerName} (Total: $${data.total}):`)
      for (const dc of data.entries) {
        console.log(`     - ${dc.player_name}: $${dc.amount} (${dc.years_remaining}yr remaining)`)
      }
    }
  } else {
    console.log('   No dead cap entries')
  }

  // 4. VERIFY BONUS CAP
  console.log('\n' + '='.repeat(60))
  console.log('\n📋 4. BONUS CAP (Trade Cap)\n')

  const { data: bonusCap } = await supabase
    .from('salarycap_bonus_cap')
    .select(`
      id,
      corresponding_owner_name,
      amount_2026,
      amount_2027,
      trade_year,
      owner:salarycap_owners(owner_name)
    `)

  if (bonusCap && bonusCap.length > 0) {
    // Group by owner
    const byOwner: Record<string, { entries: typeof bonusCap; total2026: number }> = {}
    for (const bc of bonusCap) {
      const ownerName = bc.owner?.owner_name || 'Unknown'
      if (!byOwner[ownerName]) {
        byOwner[ownerName] = { entries: [], total2026: 0 }
      }
      byOwner[ownerName].entries.push(bc)
      byOwner[ownerName].total2026 += bc.amount_2026
    }

    for (const [ownerName, data] of Object.entries(byOwner)) {
      if (data.total2026 !== 0) {
        console.log(`   ${ownerName}: ${data.total2026 > 0 ? '+' : ''}$${data.total2026} for 2026`)
        for (const bc of data.entries) {
          if (bc.amount_2026 !== 0) {
            console.log(`     - ${bc.amount_2026 > 0 ? 'From' : 'To'} ${bc.corresponding_owner_name}: ${bc.amount_2026 > 0 ? '+' : ''}$${bc.amount_2026}`)
          }
        }
      }
    }
  } else {
    console.log('   No bonus cap entries')
  }

  // 5. SUMMARY
  console.log('\n' + '='.repeat(60))
  console.log('\n📋 SUMMARY\n')

  const issues: string[] = []

  if (missingYears && missingYears.length > 0) {
    issues.push(`${missingYears.length} contracts missing years`)
  }

  if (!allCorrect) {
    const problemTeams = rosterCounts.filter(r => r.count !== 24)
    issues.push(`${problemTeams.length} teams don't have exactly 24 players`)
  }

  if (issues.length === 0) {
    console.log('✅ All checks passed! Ready to transition to in-season.')
  } else {
    console.log('⚠️  Issues to address before transition:')
    for (const issue of issues) {
      console.log(`   - ${issue}`)
    }
  }

  console.log('\n')
}

verify().catch(console.error)
