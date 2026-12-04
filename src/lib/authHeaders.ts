import { supabase } from './supabase'

/** JSON headers plus the signed-in user's Supabase token, for calls to our /api endpoints. */
export async function authJsonHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession()
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token ?? ''}` }
}
