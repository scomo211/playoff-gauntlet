/**
 * Sleeper sync (v2) — admin only.
 *
 *   POST { action: 'preview' }                                   → SyncPlan (writes nothing)
 *   POST { action: 'apply', expectedTransactionIds, bonusCap }   → ApplyResult
 *
 * Caller must send `Authorization: Bearer <supabase access token>` for a profile with is_admin.
 * Only runs while the league phase allows it (in_season).
 */
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createClient } from '@supabase/supabase-js'
import { buildPlan, applyPlan, type BonusCapEntry } from './_lib/sleeperSync.js'

export const config = { maxDuration: 60 }

const sb = createClient(
  (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL)!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
)

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })

  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!token) return res.status(401).json({ error: 'Sign in required' })
  const { data: { user } } = await sb.auth.getUser(token)
  if (!user) return res.status(401).json({ error: 'Sign in required' })
  const { data: profile } = await sb.from('profiles').select('is_admin').eq('id', user.id).single()
  if (!profile?.is_admin) return res.status(403).json({ error: 'Admins only' })

  const { data: settings } = await sb.from('salarycap_settings').select('league_phase').limit(1).single()
  if (settings?.league_phase !== 'in_season') {
    return res.status(409).json({ error: `Sleeper sync only runs in season (league is in ${settings?.league_phase ?? 'unknown'})` })
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body ?? {}
  try {
    if (body.action === 'preview') return res.json(await buildPlan(sb))
    if (body.action === 'apply') {
      if (!Array.isArray(body.expectedTransactionIds)) return res.status(400).json({ error: 'Preview first' })
      const bonusCap: BonusCapEntry[] = Array.isArray(body.bonusCap) ? body.bonusCap : []
      return res.json(await applyPlan(sb, { expectedTransactionIds: body.expectedTransactionIds, bonusCap }))
    }
    return res.status(400).json({ error: "action must be 'preview' or 'apply'" })
  } catch (e) {
    return res.status(500).json({ error: e instanceof Error ? e.message : String(e) })
  }
}
