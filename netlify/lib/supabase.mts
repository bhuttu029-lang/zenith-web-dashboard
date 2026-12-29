import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { supabaseConfig } from './config.mts'
import type { Session } from './session.mts'

let client: SupabaseClient | undefined

/** Returns null when Supabase isn't configured, and always for demo sessions. */
export function supabaseFor(session: Session): SupabaseClient | null {
  const { url, key } = supabaseConfig()
  if (session.demo_id || !url || !key) return null
  client ??= createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  return client
}

/** Resolves to the rows, or throws if Supabase reported an error. */
export async function rows<T = Record<string, unknown>>(
  query: PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const { data, error } = await query
  if (error) throw new Error(`Supabase: ${error.message}`)
  return (data ?? []) as T[]
}
