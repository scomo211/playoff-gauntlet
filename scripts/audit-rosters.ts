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

async function audit() {
  const { data: owners } = await supabase
    .from('salarycap_owners')
    .select('id, owner_name')
    .order('owner_name')

  console.log('ROSTER AUDIT - Active Contracts per Owner')
  console.log('==========================================\n')

  let allGood = true
  let totalContracts = 0

  for (const owner of owners || []) {
    const { data: contracts } = await supabase
      .from('salarycap_contracts')
      .select('id')
      .eq('owner_id', owner.id)
      .eq('contract_status', 'active')

    const count = contracts?.length || 0
    totalContracts += count
    const status = count === 24 ? '✓' : '✗'

    if (count !== 24) allGood = false

    console.log(`${status} ${owner.owner_name}: ${count}/24`)
  }

  console.log(`\n==========================================`)
  console.log(`Total active contracts: ${totalContracts}`)
  console.log(`Expected: ${(owners?.length || 0) * 24}`)
  console.log(`\nStatus: ${allGood ? 'ALL ROSTERS COMPLETE ✓' : 'ISSUES FOUND ✗'}`)
}

audit()
