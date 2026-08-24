import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync } from 'fs'
import { resolve } from 'path'

function loadEnv(filename: string) {
  const envPath = resolve(process.cwd(), filename)
  if (existsSync(envPath)) {
    const envContent = readFileSync(envPath, 'utf-8')
    for (const line of envContent.split('\n')) {
      const match = line.match(/^([^=]+)=(.*)$/)
      if (match) {
        let value = match[2].trim()
        if ((value.startsWith('"') && value.endsWith('"'))) value = value.slice(1, -1)
        process.env[match[1].trim()] = value
      }
    }
  }
}

loadEnv('.env')
loadEnv('.env.local')

const supabase = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

async function check() {
  const { data: owner } = await supabase
    .from('salarycap_owners')
    .select('id, owner_name')
    .ilike('owner_name', '%Nick Meyer%')
    .single()

  if (!owner) {
    console.log('Not found')
    return
  }

  // Get active contracts
  const { data: contracts } = await supabase
    .from('salarycap_contracts')
    .select('player_id')
    .eq('owner_id', owner.id)
    .eq('contract_status', 'active')

  const contractPlayerIds = new Set(contracts?.map(c => c.player_id) || [])

  // Get auction wins
  const { data: auction } = await supabase
    .from('salarycap_auction')
    .select('id')
    .eq('status', 'active')
    .single()

  let missingCount = 0
  if (auction) {
    const { data: wins } = await supabase
      .from('salarycap_auction_results')
      .select('player_id, winning_bid, player:salarycap_players(name)')
      .eq('auction_id', auction.id)
      .eq('winner_id', owner.id)

    const missing = (wins || []).filter(w => !contractPlayerIds.has(w.player_id))
    missingCount = missing.length

    if (missing.length > 0) {
      console.log('Missing contracts for:')
      for (const m of missing) {
        console.log(`  - ${m.player?.name} ($${m.winning_bid})`)
      }
    }

    console.log(`\nActive contracts: ${contracts?.length || 0}`)
    console.log(`Auction wins without contracts: ${missingCount}`)
    console.log(`TRUE TOTAL: ${(contracts?.length || 0) + missingCount}/24`)
  }
}

check()
