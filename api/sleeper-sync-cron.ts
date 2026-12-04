import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createClient } from '@supabase/supabase-js'

/**
 * Weekly Sleeper Sync Cron Job
 * Runs every Thursday at 10 AM UTC (6 AM ET) after Wednesday waivers process
 *
 * CORE PRINCIPLE: Sleeper rosters are the source of truth.
 * This job reconciles our cap tracking data against Sleeper's current state.
 */

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

const LEAGUE_ID = '1257102944021520384'

interface SleeperRoster {
  roster_id: number
  owner_id: string
  players: string[]
}

interface SleeperTransaction {
  transaction_id: string
  type: 'trade' | 'waiver' | 'free_agent'
  status: 'complete' | 'failed'
  adds: Record<string, number> | null
  drops: Record<string, number> | null
  roster_ids: number[]
  created: number
  settings?: { waiver_bid?: number } | null
  leg: number
}

interface SyncResult {
  trades: number
  pickups: number
  drops: number
  rosterReconciled: number
  errors: string[]
  changes: string[]
}

// Get current NFL week (approximate)
function getCurrentNFLWeek(): number {
  const seasonStart = new Date('2026-09-09') // Kickoff date
  const now = new Date()
  const diffDays = Math.floor((now.getTime() - seasonStart.getTime()) / (1000 * 60 * 60 * 24))
  return Math.max(1, Math.min(18, Math.ceil(diffDays / 7)))
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Disabled until the sync is rebuilt: it treats waiver moves as trades,
  // charges dead cap for the current season, deletes contracts, and accepts
  // unauthenticated POSTs.
  return res.status(503).json({ error: 'Sleeper sync is disabled until it is rebuilt' })

  // Verify this is a cron job or authorized request
  const authHeader = req.headers.authorization
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}` && req.method !== 'POST') {
    // Allow manual POST requests for testing
    if (req.method === 'GET') {
      return res.status(401).json({ error: 'Unauthorized' })
    }
  }

  console.log('🔄 Starting weekly Sleeper sync...')

  try {
    // Check if we're in the in_season phase
    const { data: settings } = await supabase
      .from('salarycap_settings')
      .select('current_season, league_phase')
      .single()

    if (settings?.league_phase !== 'in_season') {
      console.log(`Skipping sync - league phase is ${settings?.league_phase}, not in_season`)
      return res.status(200).json({
        success: true,
        skipped: true,
        reason: `League phase is ${settings?.league_phase}, sync only runs during in_season`,
      })
    }

    const season = settings.current_season || 2026
    const currentWeek = getCurrentNFLWeek()

    console.log(`Season: ${season}, Week: ${currentWeek}`)

    // Run the full reconciliation
    const result = await reconcileWithSleeper(season, currentWeek)

    console.log('✅ Sync complete:', result)

    return res.status(200).json({
      success: true,
      season,
      week: currentWeek,
      ...result,
    })

  } catch (error) {
    console.error('❌ Sync error:', error)
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    })
  }
}

/**
 * Main reconciliation function
 * Compares Sleeper's roster state to our cap tracking and updates accordingly
 */
async function reconcileWithSleeper(season: number, currentWeek: number): Promise<SyncResult> {
  const result: SyncResult = {
    trades: 0,
    pickups: 0,
    drops: 0,
    rosterReconciled: 0,
    errors: [],
    changes: [],
  }

  // 1. Fetch all mappings
  const [rosterOwnerMap, ownerMapping, playerMapping] = await Promise.all([
    getRosterOwnerMap(),
    getOwnerMapping(),
    getPlayerMapping(),
  ])

  // 2. Fetch current Sleeper rosters (source of truth)
  const sleeperRosters = await fetchSleeperRosters()

  // 3. Fetch our current contracts
  const { data: ourContracts } = await supabase
    .from('salarycap_contracts')
    .select('id, player_id, owner_id, salary, years_remaining, contract_status, acquisition_type')

  // Build lookup maps
  const ourContractsByPlayer: Record<string, typeof ourContracts[0]> = {}
  for (const c of ourContracts || []) {
    ourContractsByPlayer[c.player_id] = c
  }

  // 4. Process transactions for the current week (to get context like FAAB bids)
  const weekTransactions = await fetchWeekTransactions(currentWeek)
  const transactionContext = buildTransactionContext(weekTransactions, playerMapping)

  // 5. Reconcile each owner's roster against Sleeper
  for (const sleeperRoster of sleeperRosters) {
    const sleeperUserId = sleeperRoster.owner_id
    const ourOwnerId = ownerMapping[sleeperUserId]

    if (!ourOwnerId) {
      result.errors.push(`Unknown Sleeper user: ${sleeperUserId}`)
      continue
    }

    const sleeperPlayerIds = new Set(sleeperRoster.players || [])

    // Check each player on the Sleeper roster
    for (const sleeperPlayerId of sleeperPlayerIds) {
      const playerInfo = playerMapping[sleeperPlayerId]

      if (!playerInfo) {
        // Player not in our database - might need to add them
        // This is expected for players we don't track (e.g., kickers, defenses)
        continue
      }

      const ourContract = ourContractsByPlayer[playerInfo.id]

      if (!ourContract) {
        // Player on Sleeper roster but no contract in our system
        // This is a new pickup (waiver or FA)
        const txContext = transactionContext[sleeperPlayerId]

        await createFreeAgentPickupContract(
          playerInfo,
          ourOwnerId,
          season,
          currentWeek,
          txContext
        )

        result.pickups++
        result.changes.push(`PICKUP: ${playerInfo.name} to ${ourOwnerId}${txContext?.faabBid ? ` ($${txContext.faabBid} FAAB)` : ''}`)

      } else if (ourContract.owner_id !== ourOwnerId) {
        // Player exists but on different team - this is a trade
        const previousOwnerId = ourContract.owner_id

        await transferContract(ourContract, ourOwnerId, season, currentWeek)

        result.trades++
        result.changes.push(`TRADE: ${playerInfo.name} from ${previousOwnerId} to ${ourOwnerId}`)
      }
      // else: Player is where we expect them, no action needed
    }

    // Check for players we have contracts for but aren't on Sleeper roster anymore
    const ourPlayersForOwner = (ourContracts || []).filter(c => c.owner_id === ourOwnerId)

    for (const contract of ourPlayersForOwner) {
      // Find the sleeper_player_id for this contract
      const sleeperPlayerId = Object.entries(playerMapping)
        .find(([, p]) => p.id === contract.player_id)?.[0]

      if (sleeperPlayerId && !sleeperPlayerIds.has(sleeperPlayerId)) {
        // Player is not on Sleeper roster but we have a contract
        // This means they were dropped
        const playerInfo = playerMapping[sleeperPlayerId]

        await handlePlayerDrop(contract, playerInfo, season, currentWeek)

        result.drops++
        result.changes.push(`DROP: ${playerInfo?.name || 'Unknown'} from ${ourOwnerId}`)
      }
    }

    result.rosterReconciled++
  }

  // 6. Mark sync as complete
  await supabase.from('salarycap_sync_log').insert({
    sync_type: 'weekly_reconcile',
    season,
    week: currentWeek,
    result: result,
    synced_at: new Date().toISOString(),
  })

  return result
}

// Helper functions

async function getRosterOwnerMap(): Promise<Record<number, string>> {
  const response = await fetch(`https://api.sleeper.app/v1/league/${LEAGUE_ID}/rosters`)
  const rosters: SleeperRoster[] = await response.json()
  const map: Record<number, string> = {}
  for (const roster of rosters) {
    map[roster.roster_id] = roster.owner_id
  }
  return map
}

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

async function getPlayerMapping(): Promise<Record<string, { id: string; name: string; position: string }>> {
  const { data: players } = await supabase
    .from('salarycap_players')
    .select('id, sleeper_player_id, name, position')
  const map: Record<string, { id: string; name: string; position: string }> = {}
  for (const player of players || []) {
    map[player.sleeper_player_id] = { id: player.id, name: player.name, position: player.position }
  }
  return map
}

async function fetchSleeperRosters(): Promise<SleeperRoster[]> {
  const response = await fetch(`https://api.sleeper.app/v1/league/${LEAGUE_ID}/rosters`)
  return response.json()
}

async function fetchWeekTransactions(week: number): Promise<SleeperTransaction[]> {
  const response = await fetch(`https://api.sleeper.app/v1/league/${LEAGUE_ID}/transactions/${week}`)
  const transactions: SleeperTransaction[] = await response.json()
  return transactions.filter(t => t.status === 'complete')
}

interface TransactionContext {
  type: 'waiver' | 'free_agent' | 'trade'
  faabBid?: number
  fromOwnerId?: string
}

function buildTransactionContext(
  transactions: SleeperTransaction[],
  playerMapping: Record<string, { id: string; name: string; position: string }>
): Record<string, TransactionContext> {
  const context: Record<string, TransactionContext> = {}

  for (const tx of transactions) {
    if (!tx.adds) continue

    for (const sleeperPlayerId of Object.keys(tx.adds)) {
      context[sleeperPlayerId] = {
        type: tx.type,
        faabBid: tx.settings?.waiver_bid,
      }
    }
  }

  return context
}

async function createFreeAgentPickupContract(
  player: { id: string; name: string; position: string },
  ownerId: string,
  season: number,
  week: number,
  txContext?: TransactionContext
): Promise<void> {
  const notes = txContext?.faabBid
    ? `Week ${week} waiver ($${txContext.faabBid} FAAB)`
    : `Week ${week} free agent pickup`

  await supabase.from('salarycap_contracts').insert({
    player_id: player.id,
    owner_id: ownerId,
    salary: 0,
    years_total: 0,
    years_remaining: 0,
    acquisition_type: 'waiver',
    acquisition_year: season,
    is_franchise_tagged: false,
    contract_status: 'free_agent_pickup',
    offseason_decision: 'pending',
    dead_cap_if_cut: 0,
    notes,
  })

  // Log transaction
  await supabase.from('salarycap_transactions').insert({
    transaction_type: 'sign',
    player_id: player.id,
    player_name: player.name,
    from_owner_id: null,
    to_owner_id: ownerId,
    season,
    notes: `${notes} via Sleeper sync`,
  })
}

async function transferContract(
  contract: { id: string; player_id: string; salary: number; years_remaining: number },
  newOwnerId: string,
  season: number,
  week: number
): Promise<void> {
  const previousOwnerId = contract.id

  // Update contract owner
  await supabase
    .from('salarycap_contracts')
    .update({
      owner_id: newOwnerId,
      notes: `Traded week ${week}`,
      updated_at: new Date().toISOString(),
    })
    .eq('id', contract.id)

  // Get player name for logging
  const { data: player } = await supabase
    .from('salarycap_players')
    .select('name')
    .eq('id', contract.player_id)
    .single()

  // Log transaction
  await supabase.from('salarycap_transactions').insert({
    transaction_type: 'trade',
    player_id: contract.player_id,
    player_name: player?.name || 'Unknown',
    from_owner_id: previousOwnerId,
    to_owner_id: newOwnerId,
    salary: contract.salary,
    years: contract.years_remaining,
    season,
    notes: `Week ${week} trade via Sleeper sync`,
  })
}

async function handlePlayerDrop(
  contract: { id: string; player_id: string; owner_id: string; salary: number; years_remaining: number; contract_status: string },
  player: { id: string; name: string; position: string } | undefined,
  season: number,
  week: number
): Promise<void> {
  const playerName = player?.name || 'Unknown'

  if (contract.contract_status === 'free_agent_pickup') {
    // FA pickup dropped - just delete, no cap implications
    await supabase
      .from('salarycap_contracts')
      .delete()
      .eq('id', contract.id)

    await supabase.from('salarycap_transactions').insert({
      transaction_type: 'cut',
      player_id: contract.player_id,
      player_name: playerName,
      from_owner_id: contract.owner_id,
      to_owner_id: null,
      season,
      notes: `Week ${week} drop (FA pickup, no dead cap) via Sleeper sync`,
    })

  } else if (contract.contract_status === 'active' && contract.salary > 0) {
    // Active contract with salary - calculate dead cap
    // Dead cap = 40% × salary × years_remaining (per league rules)
    const deadCapAmount = Math.ceil(contract.salary * 0.4 * contract.years_remaining)

    // Create dead cap entry
    await supabase.from('salarycap_dead_cap').insert({
      owner_id: contract.owner_id,
      player_name: playerName,
      amount: deadCapAmount,
      years_remaining: 1, // Dead cap hits immediately
      original_salary: contract.salary,
      cut_year: season,
      drafted_year: season, // We don't track original draft year, use current
      notes: `Mid-season drop week ${week}`,
    })

    // Delete the contract
    await supabase
      .from('salarycap_contracts')
      .delete()
      .eq('id', contract.id)

    await supabase.from('salarycap_transactions').insert({
      transaction_type: 'cut',
      player_id: contract.player_id,
      player_name: playerName,
      from_owner_id: contract.owner_id,
      to_owner_id: null,
      salary: contract.salary,
      dead_cap_amount: deadCapAmount,
      season,
      notes: `Week ${week} drop ($${deadCapAmount} dead cap) via Sleeper sync`,
    })

  } else {
    // Other contract types (expired, etc) - just mark as dropped
    await supabase
      .from('salarycap_contracts')
      .delete()
      .eq('id', contract.id)

    await supabase.from('salarycap_transactions').insert({
      transaction_type: 'cut',
      player_id: contract.player_id,
      player_name: playerName,
      from_owner_id: contract.owner_id,
      to_owner_id: null,
      season,
      notes: `Week ${week} drop via Sleeper sync`,
    })
  }
}
