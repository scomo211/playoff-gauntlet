import type { VercelRequest } from '@vercel/node'
import type { SupabaseClient } from '@supabase/supabase-js'

type AuthFailure = { status: number; error: string }

interface Caller {
  userId: string
  isAdmin: boolean
}

/** Resolves `Authorization: Bearer <supabase access token>` to a signed-in user. */
async function getCaller(sb: SupabaseClient, req: VercelRequest): Promise<Caller | AuthFailure> {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!token) return { status: 401, error: 'Sign in required' }
  const { data: { user } } = await sb.auth.getUser(token)
  if (!user) return { status: 401, error: 'Sign in required' }
  const { data: profile } = await sb.from('profiles').select('is_admin').eq('id', user.id).single()
  return { userId: user.id, isAdmin: !!profile?.is_admin }
}

function isFailure(x: Caller | AuthFailure): x is AuthFailure {
  return 'error' in x
}

/**
 * Checks `Authorization: Bearer <supabase access token>` belongs to an admin.
 * Returns null when allowed, otherwise { status, error } to send back.
 */
export async function requireAdmin(sb: SupabaseClient, req: VercelRequest): Promise<AuthFailure | null> {
  const caller = await getCaller(sb, req)
  if (isFailure(caller)) return caller
  if (!caller.isAdmin) return { status: 403, error: 'Admins only' }
  return null
}

/**
 * Allows the caller to act as salarycap owner `ownerId` only when their profile
 * is linked to that owner (salarycap_owners.profile_id) or they are an admin.
 */
export async function requireOwnerOrAdmin(sb: SupabaseClient, req: VercelRequest, ownerId: string): Promise<AuthFailure | null> {
  const caller = await getCaller(sb, req)
  if (isFailure(caller)) return caller
  if (caller.isAdmin) return null
  const { data: owner } = await sb.from('salarycap_owners').select('profile_id').eq('id', ownerId).single()
  if (!owner || owner.profile_id !== caller.userId) return { status: 403, error: 'You can only act for your own team' }
  return null
}

/** Allows any admin, or any signed-in user linked to a salarycap owner. */
export async function requireLeagueMember(sb: SupabaseClient, req: VercelRequest): Promise<AuthFailure | null> {
  const caller = await getCaller(sb, req)
  if (isFailure(caller)) return caller
  if (caller.isAdmin) return null
  const { data: owner } = await sb.from('salarycap_owners').select('id').eq('profile_id', caller.userId).limit(1).maybeSingle()
  if (!owner) return { status: 403, error: 'League members only' }
  return null
}
