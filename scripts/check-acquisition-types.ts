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
  const { data, error } = await supabase
    .from('salarycap_contracts')
    .select('acquisition_type')
    .eq('contract_status', 'active')

  if (error) {
    console.log('Error:', error.message)
    return
  }

  const counts: Record<string, number> = {}
  data.forEach(c => {
    const type = c.acquisition_type || 'null'
    counts[type] = (counts[type] || 0) + 1
  })
  console.log('Acquisition type counts:', counts)
}

check()
