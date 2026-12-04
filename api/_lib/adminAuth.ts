import type { VercelRequest } from '@vercel/node'
import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Checks `Authorization: Bearer <supabase access token>` belongs to an admin.
 * Returns null when allowed, otherwise { status, error } to send back.
 */
export async function requireAdmin(sb: SupabaseClient, req: VercelRequest): Promise<{ status: number; error: string } | null> {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!token) return { status: 401, error: 'Sign in required' }
  const { data: { user } } = await sb.auth.getUser(token)
  if (!user) return { status: 401, error: 'Sign in required' }
  const { data: profile } = await sb.from('profiles').select('is_admin').eq('id', user.id).single()
  if (!profile?.is_admin) return { status: 403, error: 'Admins only' }
  return null
}
