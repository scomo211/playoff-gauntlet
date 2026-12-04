import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createClient } from '@supabase/supabase-js'
import { requireOwnerOrAdmin } from './_lib/adminAuth.js'

const ROSTER_SIZE = 24

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  // Create Supabase client inside handler to ensure env vars are available
  const supabaseUrl = process.env.SUPABASE_URL
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({ error: 'Missing Supabase configuration' })
  }

  const supabase = createClient(supabaseUrl, supabaseKey)

  try {
    const { player_id, owner_id } = req.body

    if (!player_id || !owner_id) {
      return res.status(400).json({ error: 'Missing required fields: player_id, owner_id' })
    }

    // Caller must be signed in as this owner (or be an admin)
    const denied = await requireOwnerOrAdmin(supabase, req, owner_id)
    if (denied) return res.status(denied.status).json({ error: denied.error })

    // SPEED MODE: All nominations win instantly for $1
    const winningBid = 1

    // Get active auction
    const { data: auction, error: auctionError } = await supabase
      .from('salarycap_auction')
      .select('*')
      .eq('status', 'active')
      .single()

    if (auctionError || !auction) {
      return res.status(400).json({ error: 'No active auction found' })
    }

    // Verify it's this owner's turn
    const currentNominatorId = auction.nomination_order[auction.current_nominator_index]
    if (currentNominatorId !== owner_id) {
      return res.status(403).json({ error: 'It is not your turn to nominate' })
    }

    // Check player hasn't already been won
    const { data: existingResult } = await supabase
      .from('salarycap_auction_results')
      .select('id')
      .eq('auction_id', auction.id)
      .eq('player_id', player_id)
      .single()

    if (existingResult) {
      return res.status(400).json({ error: 'This player has already been drafted' })
    }

    // Check owner's roster isn't full
    const { data: ownerContracts } = await supabase
      .from('salarycap_contracts')
      .select('id')
      .eq('owner_id', owner_id)
      .eq('contract_status', 'active')

    const rosterCount = ownerContracts?.length || 0
    if (rosterCount >= ROSTER_SIZE) {
      return res.status(400).json({ error: 'Your roster is full' })
    }

    // Get player info
    const { data: player, error: playerError } = await supabase
      .from('salarycap_players')
      .select('id, name, position')
      .eq('id', player_id)
      .single()

    if (playerError || !player) {
      return res.status(400).json({ error: 'Player not found' })
    }

    // Create auction item as SOLD immediately (no bidding)
    const { data: auctionItem, error: itemError } = await supabase
      .from('salarycap_auction_item')
      .insert({
        auction_id: auction.id,
        player_id: player_id,
        nominated_by: owner_id,
        opening_bid: winningBid,
        current_bid: winningBid,
        current_high_bidder: owner_id,
        timer_end_at: new Date().toISOString(), // No timer needed
        status: 'sold', // Instantly sold
        celebration_end_at: new Date(Date.now() + 3000).toISOString(), // 3 second celebration
      })
      .select('*, player:salarycap_players(*), nominator:salarycap_owners!nominated_by(*)')
      .single()

    if (itemError) throw itemError

    // Create the auction result record
    const newTotalNominations = auction.total_nominations + 1
    const { error: resultError } = await supabase
      .from('salarycap_auction_results')
      .insert({
        auction_id: auction.id,
        player_id: player_id,
        winner_id: owner_id,
        winning_bid: winningBid,
        nomination_number: newTotalNominations,
      })

    if (resultError) throw resultError

    // Add player to winner's roster
    await supabase.from('salarycap_rosters').upsert({
      owner_id: owner_id,
      player_id: player_id,
    }, { onConflict: 'player_id' })

    // Create or update contract record
    const { data: existingContract } = await supabase
      .from('salarycap_contracts')
      .select('id')
      .eq('player_id', player_id)
      .single()

    if (existingContract) {
      await supabase.from('salarycap_contracts').update({
        owner_id: owner_id,
        salary: winningBid,
        years_total: 1,
        years_remaining: 1,
        contract_status: 'active',
        acquisition_type: 'auction',
        acquisition_year: new Date().getFullYear(),
      }).eq('id', existingContract.id)
    } else {
      await supabase.from('salarycap_contracts').insert({
        player_id: player_id,
        owner_id: owner_id,
        salary: winningBid,
        years_total: 1,
        years_remaining: 1,
        contract_status: 'active',
        acquisition_type: 'auction',
        acquisition_year: new Date().getFullYear(),
      })
    }

    // Calculate next nominator (skip full rosters)
    let nextNominatorIndex = (auction.current_nominator_index + 1) % auction.nomination_order.length
    let nextNominatorId = auction.nomination_order[nextNominatorIndex]
    let checkedCount = 0
    let draftComplete = false

    while (checkedCount < auction.nomination_order.length) {
      const checkOwnerId = auction.nomination_order[nextNominatorIndex]

      const { data: contracts } = await supabase
        .from('salarycap_contracts')
        .select('id')
        .eq('owner_id', checkOwnerId)
        .eq('contract_status', 'active')

      if ((contracts?.length || 0) < ROSTER_SIZE) {
        nextNominatorId = checkOwnerId
        break
      }

      nextNominatorIndex = (nextNominatorIndex + 1) % auction.nomination_order.length
      checkedCount++
    }

    if (checkedCount >= auction.nomination_order.length) {
      draftComplete = true
    }

    // Update auction state
    if (draftComplete) {
      await supabase
        .from('salarycap_auction')
        .update({
          status: 'completed',
          total_nominations: newTotalNominations,
          updated_at: new Date().toISOString(),
        })
        .eq('id', auction.id)
    } else {
      await supabase
        .from('salarycap_auction')
        .update({
          current_nominator_index: nextNominatorIndex,
          total_nominations: newTotalNominations,
          updated_at: new Date().toISOString(),
        })
        .eq('id', auction.id)
    }

    // Get owner info for response
    const { data: ownerInfo } = await supabase
      .from('salarycap_owners')
      .select('owner_name')
      .eq('id', owner_id)
      .single()

    // Get next nominator info
    let nextNominator = null
    if (!draftComplete) {
      const { data: nominatorData } = await supabase
        .from('salarycap_owners')
        .select('id, owner_name, team_name')
        .eq('id', nextNominatorId)
        .single()
      nextNominator = nominatorData
    }

    return res.status(200).json({
      success: true,
      auction_item: auctionItem,
      draft_complete: draftComplete,
      next_nominator: nextNominator,
      message: `${player.name} goes to ${ownerInfo?.owner_name} for $${winningBid}!`
    })
  } catch (error) {
    console.error('Error nominating player:', error)
    return res.status(500).json({
      error: 'Failed to nominate player',
      details: error instanceof Error ? error.message : 'Unknown error'
    })
  }
}
