import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import AdminLayout from '../../../components/AdminLayout'
import { supabase } from '../../../lib/supabase'
import { displayOwnerName } from '../../../lib/cap'

interface Player {
  id: string
  name: string
  position: string
  nfl_team: string | null
  sleeper_player_id: string
}

interface Contract {
  id: string
  salary: number
  years_total: number
  player: Player | null
}

interface OwnerRoster {
  owner_id: string
  owner_name: string
  sleeper_display_name: string
  contracts: Contract[]
}

// Position sort order
const POS_ORDER: Record<string, number> = { QB: 1, RB: 2, WR: 3, TE: 4 }

function sortByPosition(contracts: Contract[]): Contract[] {
  return [...contracts].sort((a, b) => {
    const posA = POS_ORDER[a.player?.position || ''] || 99
    const posB = POS_ORDER[b.player?.position || ''] || 99
    if (posA !== posB) return posA - posB
    return b.salary - a.salary
  })
}

export default function SleeperExport() {
  const [rosters, setRosters] = useState<OwnerRoster[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [copiedOwner, setCopiedOwner] = useState<string | null>(null)

  useEffect(() => {
    async function fetchRosters() {
      try {
        setLoading(true)

        // Fetch all owners
        const { data: owners, error: ownersError } = await supabase
          .from('salarycap_owners')
          .select('id, owner_name, sleeper_display_name')
          .eq('is_active', true)
          .order('owner_name')

        if (ownersError) throw ownersError

        // Fetch all active contracts with player data
        const { data: contracts, error: contractsError } = await supabase
          .from('salarycap_contracts')
          .select('id, owner_id, salary, years_total, player:salarycap_players(id, name, position, nfl_team, sleeper_player_id)')
          .eq('contract_status', 'active')

        if (contractsError) throw contractsError

        // Group contracts by owner
        const rosterMap = new Map<string, Contract[]>()
        for (const contract of contracts || []) {
          const existing = rosterMap.get(contract.owner_id) || []
          // Supabase returns player as single object when using foreign key relationship
          const playerData = contract.player as unknown as Player | null
          existing.push({
            id: contract.id,
            salary: contract.salary,
            years_total: contract.years_total,
            player: playerData,
          })
          rosterMap.set(contract.owner_id, existing)
        }

        // Build roster list
        const rosterList: OwnerRoster[] = (owners || []).map(owner => ({
          owner_id: owner.id,
          owner_name: owner.owner_name,
          sleeper_display_name: owner.sleeper_display_name,
          contracts: sortByPosition(rosterMap.get(owner.id) || []),
        }))

        setRosters(rosterList)
        setError(null)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to fetch rosters')
      } finally {
        setLoading(false)
      }
    }

    fetchRosters()
  }, [])

  const copyRosterToClipboard = (roster: OwnerRoster) => {
    const playerNames = roster.contracts.map(c => c.player?.name || 'Unknown').join('\n')
    navigator.clipboard.writeText(playerNames)
    setCopiedOwner(roster.owner_id)
    setTimeout(() => setCopiedOwner(null), 2000)
  }

  const totalPlayers = rosters.reduce((sum, r) => sum + r.contracts.length, 0)

  if (loading) {
    return (
      <AdminLayout>
        <div className="flex items-center justify-center h-96">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600" />
        </div>
      </AdminLayout>
    )
  }

  return (
    <AdminLayout>
      <div className="mb-6">
        <div className="flex items-center gap-3 mb-2">
          <Link to="/admin/salarycap" className="text-gray-500 hover:text-gray-700">
            &larr; Back to Salary Cap Admin
          </Link>
        </div>
        <h1 className="text-2xl font-bold text-gray-900">Sleeper Roster Export</h1>
        <p className="text-gray-600 mt-1">
          Use this to manually enter rosters into Sleeper's draftboard.
        </p>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 mb-6">
          <p className="text-red-700 text-sm">{error}</p>
        </div>
      )}

      {/* Instructions */}
      <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 mb-6">
        <h3 className="font-semibold text-blue-900 mb-2">How to enter rosters in Sleeper:</h3>
        <ol className="text-sm text-blue-800 space-y-1 list-decimal list-inside">
          <li>In Sleeper, go to your league and click "Preview Your Draft Lobby"</li>
          <li>Each column represents a team - note which column is which owner</li>
          <li>Click each pick slot and select "Set Player"</li>
          <li>Search for each player by name and select them</li>
          <li>When done, click "Begin Draft" to finalize rosters</li>
        </ol>
      </div>

      {/* Summary */}
      <div className="bg-white border border-gray-200 rounded-lg p-4 mb-6">
        <div className="flex gap-8">
          <div>
            <span className="text-gray-500 text-sm">Total Owners</span>
            <div className="text-2xl font-bold">{rosters.length}</div>
          </div>
          <div>
            <span className="text-gray-500 text-sm">Total Players</span>
            <div className="text-2xl font-bold">{totalPlayers}</div>
          </div>
          <div>
            <span className="text-gray-500 text-sm">Per Roster</span>
            <div className="text-2xl font-bold">{rosters.length > 0 ? Math.round(totalPlayers / rosters.length) : 0}</div>
          </div>
        </div>
      </div>

      {/* Rosters by owner */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {rosters.map(roster => (
          <div key={roster.owner_id} className="bg-white border border-gray-200 rounded-lg overflow-hidden">
            <div className="bg-gray-50 border-b border-gray-200 px-4 py-3 flex justify-between items-center">
              <div>
                <h3 className="font-semibold text-gray-900">{displayOwnerName(roster.owner_name)}</h3>
                <p className="text-xs text-gray-500">@{roster.sleeper_display_name}</p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-sm text-gray-500">{roster.contracts.length} players</span>
                <button
                  onClick={() => copyRosterToClipboard(roster)}
                  className={`px-3 py-1 text-xs font-medium rounded transition ${
                    copiedOwner === roster.owner_id
                      ? 'bg-green-100 text-green-700'
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  {copiedOwner === roster.owner_id ? 'Copied!' : 'Copy Names'}
                </button>
              </div>
            </div>
            <div className="max-h-[400px] overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 sticky top-0">
                  <tr>
                    <th className="text-left px-3 py-2 text-xs font-medium text-gray-500">Player</th>
                    <th className="text-center px-2 py-2 text-xs font-medium text-gray-500">Pos</th>
                    <th className="text-right px-3 py-2 text-xs font-medium text-gray-500">Salary</th>
                  </tr>
                </thead>
                <tbody>
                  {roster.contracts.map((contract, idx) => (
                    <tr key={contract.id} className={idx % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                      <td className="px-3 py-2">
                        <span className="font-medium">{contract.player?.name || 'Unknown'}</span>
                        {contract.player?.nfl_team && (
                          <span className="text-gray-400 text-xs ml-1">({contract.player.nfl_team})</span>
                        )}
                      </td>
                      <td className="text-center px-2 py-2">
                        <span className={`text-xs font-medium px-1.5 py-0.5 rounded ${
                          contract.player?.position === 'QB' ? 'bg-red-100 text-red-700' :
                          contract.player?.position === 'RB' ? 'bg-blue-100 text-blue-700' :
                          contract.player?.position === 'WR' ? 'bg-green-100 text-green-700' :
                          contract.player?.position === 'TE' ? 'bg-purple-100 text-purple-700' :
                          'bg-gray-100 text-gray-700'
                        }`}>
                          {contract.player?.position || '?'}
                        </span>
                      </td>
                      <td className="text-right px-3 py-2 font-mono text-gray-600">
                        ${contract.salary}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </div>

      {/* Full roster list for quick reference */}
      <div className="mt-8 bg-white border border-gray-200 rounded-lg overflow-hidden">
        <div className="bg-gray-50 border-b border-gray-200 px-4 py-3">
          <h3 className="font-semibold text-gray-900">All Players by Owner (Copy-Paste Format)</h3>
          <p className="text-xs text-gray-500 mt-1">Each section can be copied for Sleeper entry</p>
        </div>
        <div className="p-4 space-y-6">
          {rosters.map(roster => (
            <div key={roster.owner_id}>
              <div className="flex items-center justify-between mb-2">
                <h4 className="font-semibold text-gray-700">{displayOwnerName(roster.owner_name)}</h4>
                <button
                  onClick={() => copyRosterToClipboard(roster)}
                  className="text-xs text-blue-600 hover:text-blue-800"
                >
                  Copy
                </button>
              </div>
              <pre className="bg-gray-50 p-3 rounded text-xs text-gray-600 overflow-x-auto">
                {roster.contracts.map(c => c.player?.name || 'Unknown').join('\n')}
              </pre>
            </div>
          ))}
        </div>
      </div>
    </AdminLayout>
  )
}
