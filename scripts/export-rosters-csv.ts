import { createClient } from '@supabase/supabase-js'
import * as fs from 'fs'

const supabaseUrl = 'https://ljwzxhtsbsarqwvclckm.supabase.co'
const supabaseKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imxqd3p4aHRzYnNhcnF3dmNsY2ttIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njc2MzIxNTQsImV4cCI6MjA4MzIwODE1NH0.9TmGZ0mXLr74pwVB6rk7v-Bna84ZMk4JNTvo_JRFaJE'

const supabase = createClient(supabaseUrl, supabaseKey)

interface PlayerInfo {
  name: string
  position: string
  nfl_team: string
  salary: number
  fantasy_rank: number | null
  sleeper_player_id?: string
}

async function exportRosters() {
  console.log('Fetching full 24-player rosters sorted by Fantasy Pros ranking...\n')

  // Get all owners
  const { data: owners, error: ownersError } = await supabase
    .from('salarycap_owners')
    .select('id, owner_name')
    .order('owner_name')

  if (ownersError) {
    console.error('Error fetching owners:', ownersError)
    return
  }

  // Load snapshot for kept players from before the auction
  const snapshotPath = 'snapshots/roster-snapshot-2026-08-19T15-57-02-445Z.json'
  const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf-8'))

  // Get kept contracts from snapshot (active contracts that were kept)
  const keptContracts = snapshot.tables.contracts.filter(
    (c: any) => c.contract_status === 'active' && c.offseason_decision === 'keep'
  )

  // Get franchise tagged players (these have expired status but were tagged)
  const taggedContracts = snapshot.tables.contracts.filter(
    (c: any) => c.is_franchise_tagged
  )

  // Get signed free agent pickups
  const signedFAs = snapshot.tables.free_agent_pickups.filter(
    (p: any) => p.offseason_decision === 'sign'
  )

  // Combine all pre-auction players
  const allPreAuctionPlayers = [
    ...keptContracts.map((c: any) => ({ ...c, source: 'kept' })),
    ...taggedContracts.map((c: any) => ({ ...c, source: 'tagged' })),
    ...signedFAs.map((p: any) => ({ ...p, source: 'fa_sign' })),
  ]

  // Get all player IDs to fetch their fantasy ranks
  const allPlayerIds = allPreAuctionPlayers.map((c: any) => c.player_id).filter(Boolean)

  // Fetch fantasy ranks for all pre-auction players
  const { data: playerRanks } = await supabase
    .from('salarycap_players')
    .select('id, fantasy_rank')
    .in('id', allPlayerIds)

  const rankMap = new Map<string, number | null>()
  playerRanks?.forEach(p => rankMap.set(p.id, p.fantasy_rank))

  // Get auction results with player info
  const { data: auctionResults, error: auctionError } = await supabase
    .from('salarycap_auction_results')
    .select(`
      winner_id,
      winning_bid,
      player:salarycap_players(name, position, nfl_team, fantasy_rank, sleeper_player_id)
    `)

  if (auctionError) {
    console.error('Error fetching auction results:', auctionError)
    return
  }

  // Group players by owner - start with pre-auction players
  const rostersByOwner = new Map<string, PlayerInfo[]>()
  const addedPlayers = new Set<string>() // Track by name to avoid duplicates

  // Add pre-auction players (kept, tagged, and signed FAs)
  allPreAuctionPlayers.forEach((item: any) => {
    const player = item.player
    if (!player) return

    // Skip if already added (avoid duplicates)
    if (addedPlayers.has(player.name)) return

    const ownerId = item.owner_id
    const existing = rostersByOwner.get(ownerId) || []
    existing.push({
      name: player.name,
      position: player.position,
      nfl_team: player.nfl_team || 'FA',
      salary: item.salary || item.extension_cost || 0,
      fantasy_rank: rankMap.get(item.player_id) || null,
      sleeper_player_id: player.sleeper_player_id,
    })
    rostersByOwner.set(ownerId, existing)
    addedPlayers.add(player.name)
  })

  // Add auction results (newly drafted players)
  auctionResults.forEach(result => {
    const player = result.player as { name: string; position: string; nfl_team: string; fantasy_rank: number | null; sleeper_player_id?: string } | null
    if (!player) return

    // Skip if already added from kept contracts
    if (addedPlayers.has(player.name)) return

    const existing = rostersByOwner.get(result.winner_id) || []
    existing.push({
      name: player.name,
      position: player.position,
      nfl_team: player.nfl_team || 'FA',
      salary: result.winning_bid,
      fantasy_rank: player.fantasy_rank,
      sleeper_player_id: player.sleeper_player_id,
    })
    rostersByOwner.set(result.winner_id, existing)
    addedPlayers.add(player.name)
  })

  const totalPlayers = Array.from(rostersByOwner.values()).reduce((sum, arr) => sum + arr.length, 0)

  // Sort players by fantasy_rank within each roster (lowest rank = best player first)
  // Players without a rank go to the end
  rostersByOwner.forEach((players) => {
    players.sort((a, b) => {
      // If both have ranks, sort by rank (lower is better)
      if (a.fantasy_rank !== null && b.fantasy_rank !== null) {
        return a.fantasy_rank - b.fantasy_rank
      }
      // If only a has rank, a comes first
      if (a.fantasy_rank !== null) return -1
      // If only b has rank, b comes first
      if (b.fantasy_rank !== null) return 1
      // If neither has rank, sort alphabetically
      return a.name.localeCompare(b.name)
    })
  })

  // Build CSV with each owner as a column
  // Header row: owner names
  const headerRow = owners.map(o => `"${o.owner_name}"`).join(',')

  // Find max roster size
  let maxPlayers = 0
  owners.forEach(owner => {
    const players = rostersByOwner.get(owner.id) || []
    if (players.length > maxPlayers) maxPlayers = players.length
  })

  // Build rows - each row is one player slot across all owners
  const rows: string[] = [headerRow]
  for (let i = 0; i < maxPlayers; i++) {
    const row = owners.map(owner => {
      const players = rostersByOwner.get(owner.id) || []
      const player = players[i]
      return player ? `"${player.name}"` : ''
    }).join(',')
    rows.push(row)
  }

  const csvContent = rows.join('\n')
  const outputPath = 'rosters-export.csv'
  fs.writeFileSync(outputPath, csvContent)
  console.log(`CSV exported to: ${outputPath}`)
  console.log(`Total: ${totalPlayers} players across ${owners.length} owners`)
  console.log(`  - ${keptContracts.length} kept contracts`)
  console.log(`  - ${taggedContracts.length} franchise tagged`)
  console.log(`  - ${signedFAs.length} signed free agents`)
  console.log(`  - ${auctionResults.length} from 2026 auction\n`)
  console.log('Format: Each column is an owner, players sorted by fantasy rank (best at top)')
}

exportRosters().catch(console.error)
