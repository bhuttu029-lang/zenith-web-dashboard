import type { Config, Context } from '@netlify/functions'
import { ownerId } from '../lib/config.mts'
import { apiHandler, BadRequest, json, notFound, readBody, text } from '../lib/http.mts'
import { isOwner, readSession, type Session } from '../lib/session.mts'
import { readLocal, updateLocal, type Mood } from '../lib/store.mts'
import { rows, supabaseFor } from '../lib/supabase.mts'

async function state(session: Session) {
  const supabase = supabaseFor(session)
  const local = await readLocal(session)
  let { owners, blacklist, moods } = local

  if (supabase) {
    owners = []
    blacklist = []
    moods = []
    try {
      const [ownerRows, blacklistRows, moodRows] = await Promise.all([
        rows<{ user_id: string }>(supabase.from('bot_owners').select('user_id::text')),
        rows<{ user_id: string }>(supabase.from('blacklisted_users').select('user_id::text')),
        rows<Mood>(supabase.from('session_moods').select('user_id::text,mood_description')),
      ])
      owners = ownerRows.map((row) => row.user_id)
      blacklist = blacklistRows.map((row) => row.user_id)
      moods = moodRows
    } catch (error) {
      console.error('[ADMIN] State fetch error:', error)
    }
  }

  return json({
    maintenance_mode: local.maintenance_mode,
    owners: [...new Set([ownerId(), ...owners])],
    blacklist,
    moods,
  })
}

async function maintenance(req: Request, session: Session) {
  const enabled = Boolean((await readBody(req)).enabled)
  await updateLocal(session, (local) => {
    local.maintenance_mode = enabled
  })
  return json({ maintenance_mode: enabled })
}

/** Bot owners and blacklisted users are both plain lists of user IDs. */
async function userList(req: Request, session: Session, table: 'bot_owners' | 'blacklisted_users', userId: string) {
  const supabase = supabaseFor(session)
  const list = table === 'bot_owners' ? 'owners' : 'blacklist'
  const adding = req.method === 'POST'

  if (table === 'bot_owners' && !adding && userId === ownerId()) {
    throw new BadRequest('Cannot remove primary owner')
  }
  if (supabase) {
    await rows(
      adding
        ? supabase.from(table).upsert({ user_id: userId })
        : supabase.from(table).delete().eq('user_id', userId),
    )
  } else {
    await updateLocal(session, (local) => {
      const others = local[list].filter((id) => id !== userId)
      local[list] = adding ? [...others, userId] : others
    })
  }
  const status = table === 'bot_owners' ? ['added', 'removed'] : ['blacklisted', 'unblacklisted']
  return json({ status: status[adding ? 0 : 1], user_id: userId })
}

async function moods(req: Request, session: Session, userId: string, data: Record<string, unknown>) {
  const supabase = supabaseFor(session)
  const adding = req.method === 'POST'
  const mood: Mood = { user_id: userId, mood_description: text(data.mood_description).trim() }

  if (supabase) {
    await rows(
      adding
        ? supabase.from('session_moods').upsert(mood)
        : supabase.from('session_moods').delete().eq('user_id', userId),
    )
  } else {
    await updateLocal(session, (local) => {
      const others = local.moods.filter((entry) => entry.user_id !== userId)
      local.moods = adding ? [...others, mood] : others
    })
  }
  return json(adding ? { status: 'saved', ...mood } : { status: 'deleted', user_id: userId })
}

export default apiHandler(async (req: Request, context: Context) => {
  const session = await readSession(context)
  if (!isOwner(session)) return notFound()

  const { resource } = context.params
  if (resource === 'state' && req.method === 'GET') return state(session)
  if (resource === 'maintenance' && req.method === 'POST') return maintenance(req, session)
  if (!['owners', 'blacklist', 'moods'].includes(resource)) return notFound()
  if (req.method === 'GET') return json({ error: 'Method not allowed' }, 405)

  const data = await readBody(req)
  const userId = text(data.user_id).trim()
  if (!userId) throw new BadRequest('User ID required')
  if (resource === 'moods') return moods(req, session, userId, data)
  return userList(req, session, resource === 'owners' ? 'bot_owners' : 'blacklisted_users', userId)
})

export const config: Config = {
  path: '/api/admin/:resource',
  method: ['GET', 'POST', 'DELETE'],
}
