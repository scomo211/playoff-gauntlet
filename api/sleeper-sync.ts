import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createClient } from '@supabase/supabase-js'

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

const LEAGUE_ID = '1257102944021520384'

// Types for Sleeper API responses
interface SleeperTransaction {
  transaction_id: string
  type: 'trade' | 'waiver' | 'free_agent'
  status: 'complete' | 'failed'
  adds: Record<string, number> | null  // { player_id: roster_id }
  drops: Record<string, number> | null // { player_id: roster_id }
  roster_ids: number[]
  created: number
  status_updated: number
  settings?: {
    waiver_bid?: number
  } | null
  leg: number  // week number
}

interface SleeperRoster {
  roster_id: number
  owner_id: string
}

interface ProcessedTransaction {
  sleeper_transaction_id: string
  transaction_type: 'trade' | 'waiver' | 'free_agent' | 'drop'
  player_id: string
  player_name: string
  from_owner_id: string | null
  to_owner_id: string | null
  week: number
  season: number
  waiver_bid: number | null
  processed_at: string
}

// Fetch roster ID to owner ID mapping
async function getRosterOwnerMap(): Promise<Record<number, string>> {
  const response = await fetch(`https://api.sleeper.app/v1/league/${LEAGUE_ID}/rosters`)
  const rosters: SleeperRoster[] = await response.json()

  const map: Record<number, string> = {}
  for (const roster of rosters) {
    map[roster.roster_id] = roster.owner_id
  }
  return map
}

// Fetch our owner mapping (sleeper_user_id -> our owner_id)
async function getOwnerMapping(): Promise<Record<string, string>> {
  const { data: owners } = await supabase
    .from('salarycap_owners')
    .select('id, sleeper_user_id')

  const map: Record<string, string> = {}
  for (const owner of owners || []) {
    map[owner.sleeper_user_id] = owner.id
  }
  return map
}

// Fetch player mapping (sleeper_player_id -> our player info)
async function getPlayerMapping(): Promise<Record<string, { id: string; name: string }>> {
  const { data: players } = await supabase
    .from('salarycap_players')
    .select('id, sleeper_player_id, name')

  const map: Record<string, { id: string; name: string }> = {}
  for (const player of players || []) {
    map[player.sleeper_player_id] = { id: player.id, name: player.name }
  }
  return map
}

// Fetch transactions for a specific week
async function fetchWeekTransactions(week: number): Promise<SleeperTransaction[]> {
  const response = await fetch(
    `https://api.sleeper.app/v1/league/${LEAGUE_ID}/transactions/${week}`
  )
  const transactions: SleeperTransaction[] = await response.json()

  // Only return completed transactions
  return transactions.filter(t => t.status === 'complete')
}

// Check if we've already processed this transaction
async function isTransactionProcessed(transactionId: string): Promise<boolean> {
  const { data } = await supabase
    .from('salarycap_sleeper_transactions')
    .select('id')
    .eq('sleeper_transaction_id', transactionId)
    .single()

  return !!data
}

// Process a trade transaction
async function processTrade(
  transaction: SleeperTransaction,
  rosterOwnerMap: Record<number, string>,
  ownerMapping: Record<string, string>,
  playerMapping: Record<string, { id: string; name: string }>,
  season: number
): Promise<{ changes: string[]; errors: string[] }> {
  const changes: string[] = []
  const errors: string[] = []

  if (!transaction.adds || !transaction.drops) {
    return { changes, errors: ['Trade missing adds/drops data'] }
  }

  // In a trade, adds and drops have the same player IDs
  // adds[player_id] = roster_id who received
  // drops[player_id] = roster_id who lost

  for (const [sleeperPlayerId, toRosterId] of Object.entries(transaction.adds)) {
    const fromRosterId = transaction.drops[sleeperPlayerId]
    if (!fromRosterId) continue

    const playerInfo = playerMapping[sleeperPlayerId]
    if (!playerInfo) {
      errors.push(`Unknown player: ${sleeperPlayerId}`)
      continue
    }

    const fromSleeperUserId = rosterOwnerMap[fromRosterId]
    const toSleeperUserId = rosterOwnerMap[toRosterId]

    const fromOwnerId = ownerMapping[fromSleeperUserId]
    const toOwnerId = ownerMapping[toSleeperUserId]

    if (!fromOwnerId || !toOwnerId) {
      errors.push(`Unknown owner mapping for roster ${fromRosterId} or ${toRosterId}`)
      continue
    }

    // Update the contract's owner_id
    const { error: updateError } = await supabase
      .from('salarycap_contracts')
      .update({ owner_id: toOwnerId, updated_at: new Date().toISOString() })
      .eq('player_id', playerInfo.id)
      .eq('owner_id', fromOwnerId)

    if (updateError) {
      errors.push(`Failed to update contract for ${playerInfo.name}: ${updateError.message}`)
    } else {
      changes.push(`TRADE: ${playerInfo.name} from owner ${fromOwnerId} to ${toOwnerId}`)
    }

    // Log the transaction
    await supabase.from('salarycap_transactions').insert({
      transaction_type: 'trade',
      player_id: playerInfo.id,
      player_name: playerInfo.name,
      from_owner_id: fromOwnerId,
      to_owner_id: toOwnerId,
      season,
      notes: `Week ${transaction.leg} trade via Sleeper sync`,
    })
  }

  return { changes, errors }
}

// Process a waiver or free agent pickup
async function processPickup(
  transaction: SleeperTransaction,
  rosterOwnerMap: Record<number, string>,
  ownerMapping: Record<string, string>,
  playerMapping: Record<string, { id: string; name: string }>,
  season: number
): Promise<{ changes: string[]; errors: string[] }> {
  const changes: string[] = []
  const errors: string[] = []

  if (!transaction.adds) {
    return { changes, errors }
  }

  for (const [sleeperPlayerId, rosterId] of Object.entries(transaction.adds)) {
    const playerInfo = playerMapping[sleeperPlayerId]

    const sleeperUserId = rosterOwnerMap[rosterId]
    const ownerId = ownerMapping[sleeperUserId]

    if (!ownerId) {
      errors.push(`Unknown owner for roster ${rosterId}`)
      continue
    }

    // Check if player has an existing contract
    const { data: existingContract } = await supabase
      .from('salarycap_contracts')
      .select('id, owner_id')
      .eq('player_id', playerInfo?.id || '')
      .single()

    if (existingContract) {
      // Player has a contract - this shouldn't happen mid-season
      // unless they were dropped and re-acquired
      if (existingContract.owner_id !== ownerId) {
        errors.push(`${playerInfo?.name || sleeperPlayerId} has existing contract with different owner`)
      }
      continue
    }

    // New pickup - check if player exists in our system
    if (!playerInfo) {
      // Player not in our system - might need to add them
      errors.push(`Unknown player picked up: ${sleeperPlayerId} (may need to sync players)`)
      continue
    }

    // Create a free_agent_pickup contract (can be kept for $5 next offseason)
    const { error: insertError } = await supabase
      .from('salarycap_contracts')
      .insert({
        player_id: playerInfo.id,
        owner_id: ownerId,
        salary: 0,  // No salary during season
        years_total: 0,
        years_remaining: 0,
        acquisition_type: transaction.type === 'waiver' ? 'waiver' : 'waiver',  // Both count as waiver for cap purposes
        acquisition_year: season,
        is_franchise_tagged: false,
        contract_status: 'free_agent_pickup',
        offseason_decision: 'pending',
        dead_cap_if_cut: 0,
        notes: `Week ${transaction.leg} ${transaction.type} pickup${transaction.settings?.waiver_bid ? ` ($${transaction.settings.waiver_bid} FAAB)` : ''}`,
      })

    if (insertError) {
      // Might be a duplicate - that's okay
      if (!insertError.message.includes('duplicate')) {
        errors.push(`Failed to create contract for ${playerInfo.name}: ${insertError.message}`)
      }
    } else {
      const bidInfo = transaction.settings?.waiver_bid ? ` ($${transaction.settings.waiver_bid} FAAB)` : ''
      changes.push(`${transaction.type.toUpperCase()}: ${playerInfo.name} to owner ${ownerId}${bidInfo}`)
    }

    // Log the transaction
    await supabase.from('salarycap_transactions').insert({
      transaction_type: 'sign',
      player_id: playerInfo.id,
      player_name: playerInfo.name,
      from_owner_id: null,
      to_owner_id: ownerId,
      season,
      notes: `Week ${transaction.leg} ${transaction.type} pickup${transaction.settings?.waiver_bid ? ` ($${transaction.settings.waiver_bid} FAAB)` : ''} via Sleeper sync`,
    })
  }

  // Process drops
  if (transaction.drops) {
    for (const [sleeperPlayerId, rosterId] of Object.entries(transaction.drops)) {
      // Skip if this player was also added (trade or swap)
      if (transaction.adds && transaction.adds[sleeperPlayerId]) continue

      const playerInfo = playerMapping[sleeperPlayerId]
      if (!playerInfo) continue

      const sleeperUserId = rosterOwnerMap[rosterId]
      const ownerId = ownerMapping[sleeperUserId]

      // Check if player has an active contract that needs handling
      const { data: contract } = await supabase
        .from('salarycap_contracts')
        .select('id, contract_status, salary, years_remaining')
        .eq('player_id', playerInfo.id)
        .eq('owner_id', ownerId)
        .single()

      if (contract) {
        if (contract.contract_status === 'free_agent_pickup') {
          // FA pickup dropped - just delete the contract
          await supabase
            .from('salarycap_contracts')
            .delete()
            .eq('id', contract.id)

          changes.push(`DROP: ${playerInfo.name} (FA pickup, no cap impact)`)
        } else if (contract.contract_status === 'active') {
          // Active contract dropped mid-season
          // Mark for offseason dead cap processing
          await supabase
            .from('salarycap_contracts')
            .update({
              contract_status: 'dropped_mid_season',
              notes: `Dropped week ${transaction.leg}`,
              updated_at: new Date().toISOString()
            })
            .eq('id', contract.id)

          changes.push(`DROP: ${playerInfo.name} (active contract $${contract.salary}/${contract.years_remaining}yr - dead cap pending)`)
        }
      }

      // Log the drop
      await supabase.from('salarycap_transactions').insert({
        transaction_type: 'cut',
        player_id: playerInfo.id,
        player_name: playerInfo.name,
        from_owner_id: ownerId,
        to_owner_id: null,
        season,
        notes: `Week ${transaction.leg} drop via Sleeper sync`,
      })
    }
  }

  return { changes, errors }
}

// Mark transaction as processed
async function markTransactionProcessed(
  transaction: SleeperTransaction,
  season: number
): Promise<void> {
  await supabase.from('salarycap_sleeper_transactions').insert({
    sleeper_transaction_id: transaction.transaction_id,
    transaction_type: transaction.type,
    week: transaction.leg,
    season,
    raw_data: transaction,
    processed_at: new Date().toISOString(),
  })
}

// Main sync function
async function syncWeek(week: number, season: number): Promise<{
  processed: number
  skipped: number
  changes: string[]
  errors: string[]
}> {
  const changes: string[] = []
  const errors: string[] = []
  let processed = 0
  let skipped = 0

  // Fetch mappings
  const rosterOwnerMap = await getRosterOwnerMap()
  const ownerMapping = await getOwnerMapping()
  const playerMapping = await getPlayerMapping()

  // Fetch transactions for the week
  const transactions = await fetchWeekTransactions(week)

  for (const transaction of transactions) {
    // Check if already processed
    const alreadyProcessed = await isTransactionProcessed(transaction.transaction_id)
    if (alreadyProcessed) {
      skipped++
      continue
    }

    let result: { changes: string[]; errors: string[] }

    switch (transaction.type) {
      case 'trade':
        result = await processTrade(transaction, rosterOwnerMap, ownerMapping, playerMapping, season)
        break
      case 'waiver':
      case 'free_agent':
        result = await processPickup(transaction, rosterOwnerMap, ownerMapping, playerMapping, season)
        break
      default:
        result = { changes: [], errors: [`Unknown transaction type: ${transaction.type}`] }
    }

    changes.push(...result.changes)
    errors.push(...result.errors)

    // Mark as processed
    await markTransactionProcessed(transaction, season)
    processed++
  }

  return { processed, skipped, changes, errors }
}

// API handler
export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Disabled until the sync is rebuilt: it treats waiver moves as trades,
  // charges dead cap for the current season, and deletes contracts.
  return res.status(503).json({ error: 'Sleeper sync is disabled until it is rebuilt' })

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  try {
    const { week, season = 2026, syncAll = false } = req.body || {}

    // Get current settings for season
    const { data: settings } = await supabase
      .from('salarycap_settings')
      .select('current_season, league_phase')
      .single()

    const currentSeason = season || settings?.current_season || 2026

    // Check if we're in-season
    if (settings?.league_phase !== 'in_season') {
      return res.status(400).json({
        error: 'Sync only available during in_season phase',
        currentPhase: settings?.league_phase
      })
    }

    const results: {
      week: number
      processed: number
      skipped: number
      changes: string[]
      errors: string[]
    }[] = []

    if (syncAll) {
      // Sync all weeks 1-18
      for (let w = 1; w <= 18; w++) {
        const result = await syncWeek(w, currentSeason)
        if (result.processed > 0 || result.errors.length > 0) {
          results.push({ week: w, ...result })
        }
      }
    } else if (week) {
      // Sync specific week
      const result = await syncWeek(week, currentSeason)
      results.push({ week, ...result })
    } else {
      // Determine current NFL week and sync that
      // For now, just return an error asking for week
      return res.status(400).json({ error: 'Please specify week or syncAll: true' })
    }

    const totalProcessed = results.reduce((sum, r) => sum + r.processed, 0)
    const totalSkipped = results.reduce((sum, r) => sum + r.skipped, 0)
    const allChanges = results.flatMap(r => r.changes)
    const allErrors = results.flatMap(r => r.errors)

    return res.status(200).json({
      success: true,
      summary: {
        processed: totalProcessed,
        skipped: totalSkipped,
        changesCount: allChanges.length,
        errorsCount: allErrors.length,
      },
      results,
      changes: allChanges,
      errors: allErrors,
    })

  } catch (error) {
    console.error('Sleeper sync error:', error)
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'Unknown error'
    })
  }
}
