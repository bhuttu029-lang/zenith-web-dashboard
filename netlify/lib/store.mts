import { randomBytes } from 'node:crypto'
import { getStore } from '@netlify/blobs'
import type { Session } from './session.mts'

/**
 * Replaces the in-memory LOCAL_STORE from app.py, because functions keep nothing in memory between
 * requests. It holds the maintenance flag, and everything else when Supabase isn't in use.
 */
export interface LocalStore {
  maintenance_mode: boolean
  custom_commands: Record<string, CustomCommand[]>
  custom_responders: Record<string, CustomResponder[]>
  antinuke_configs: Record<string, Record<string, unknown>>
  owners: string[]
  blacklist: string[]
  moods: Mood[]
}

export interface CustomCommand {
  guild_id: string
  command_name: string
  use_prefix: boolean
  action_type: string
  extra_val: string
}

export interface CustomResponder {
  guild_id: string
  keyword: string
  match_type: string
  response: string
}

export interface Mood {
  user_id: string
  mood_description: string
}

// Previews get their own store so that testing one never changes production.
const blobStore = () =>
  getStore({
    name: Netlify.context?.deploy?.context === 'production' ? 'zenith-web' : 'zenith-web-preview',
    consistency: 'strong',
  })

// Each demo visitor gets a private copy, so demo edits are never shown to anyone else.
const storeKey = (session: Session) => (session.demo_id ? `demo/${session.demo_id}` : 'local')

export async function readLocal(session: Session): Promise<LocalStore> {
  const saved = (await blobStore().get(storeKey(session), { type: 'json' })) as Partial<LocalStore> | null
  return {
    maintenance_mode: false,
    custom_commands: {},
    custom_responders: {},
    antinuke_configs: {},
    owners: [],
    blacklist: [],
    moods: [],
    ...saved,
  }
}

export async function updateLocal(session: Session, change: (data: LocalStore) => void): Promise<LocalStore> {
  const data = await readLocal(session)
  change(data)
  await blobStore().setJSON(storeKey(session), data)
  return data
}

/** Signing key used when FLASK_SECRET_KEY isn't set. Generated once, then shared by every function. */
export async function generatedSessionSecret(): Promise<string> {
  const store = blobStore()
  const existing = await store.get('session-secret', { type: 'text' })
  if (existing) return existing
  await store.set('session-secret', randomBytes(32).toString('hex'), { onlyIfNew: true })
  const secret = await store.get('session-secret', { type: 'text' })
  if (!secret) throw new Error('Could not create a session signing key')
  return secret
}
