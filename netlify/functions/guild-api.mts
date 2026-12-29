import type { Config, Context } from '@netlify/functions'
import { apiHandler, BadRequest, json, notFound, readBody, text } from '../lib/http.mts'
import { canManageGuild, readSession, type Session } from '../lib/session.mts'
import { readLocal, updateLocal, type CustomCommand, type CustomResponder } from '../lib/store.mts'
import { rows, supabaseFor } from '../lib/supabase.mts'

// Discord IDs are too large for a JavaScript number. `::text` makes Supabase return them as strings,
// so they aren't silently rounded.
const ANTINUKE_COLUMNS =
  'guild_id::text,enabled,punishment,quarantine_role_id::text,log_channel_id::text,thresholds'

const DEFAULT_THRESHOLDS = {
  ban: [3, 60],
  kick: [3, 60],
  channel_create: [3, 60],
  channel_delete: [3, 60],
  role_create: [3, 60],
  role_delete: [3, 60],
  webhook_create: [1, 60],
  high_perm_update: [1, 60],
  member_role_grant: [2, 60],
  bot_add: [1, 60],
}

function optionalId(value: unknown, label: string): string | null {
  const id = text(value).trim()
  if (!id) return null
  if (!/^\d+$/.test(id)) throw new BadRequest(`${label} must be a numeric Discord ID`)
  return id
}

async function overview(_req: Request, session: Session, guildId: string) {
  const supabase = supabaseFor(session)
  const local = await readLocal(session)
  const result = {
    commands_count: 0,
    responders_count: 0,
    antinuke_enabled: false,
    leaderboard: [] as unknown[],
    maintenance_mode: local.maintenance_mode,
  }

  if (!supabase) {
    result.commands_count = local.custom_commands[guildId]?.length ?? 0
    result.responders_count = local.custom_responders[guildId]?.length ?? 0
    result.antinuke_enabled = Boolean(local.antinuke_configs[guildId]?.enabled)
    return json(result)
  }

  try {
    const [commands, responders, antinuke, leaderboard] = await Promise.all([
      rows(supabase.from('server_custom_commands').select('command_name').eq('guild_id', guildId)),
      rows(supabase.from('server_custom_responders').select('keyword').eq('guild_id', guildId)),
      rows(supabase.from('guild_configs').select('enabled').eq('guild_id', guildId)),
      rows(
        supabase
          .from('user_message_stats')
          .select('user_id::text,total_messages,weekly_messages')
          .eq('guild_id', guildId)
          .order('total_messages', { ascending: false })
          .limit(10),
      ),
    ])
    result.commands_count = commands.length
    result.responders_count = responders.length
    result.antinuke_enabled = Boolean(antinuke[0]?.enabled)
    result.leaderboard = leaderboard
  } catch (error) {
    console.error('[API] Overview error:', error)
  }
  return json(result)
}

async function commands(req: Request, session: Session, guildId: string) {
  const supabase = supabaseFor(session)
  if (req.method === 'GET') {
    return json(
      supabase
        ? await rows(supabase.from('server_custom_commands').select('*').eq('guild_id', guildId))
        : ((await readLocal(session)).custom_commands[guildId] ?? []),
    )
  }

  const data = await readBody(req)
  const name = text(data.command_name).toLowerCase().trim()
  const without = (list: CustomCommand[] = []) => list.filter((command) => command.command_name !== name)

  if (req.method === 'DELETE') {
    if (supabase) {
      await rows(supabase.from('server_custom_commands').delete().eq('guild_id', guildId).eq('command_name', name))
    } else {
      await updateLocal(session, (local) => {
        local.custom_commands[guildId] = without(local.custom_commands[guildId])
      })
    }
    return json({ status: 'deleted' })
  }

  if (!name) throw new BadRequest('Command name is required')
  const command: CustomCommand = {
    guild_id: guildId,
    command_name: name,
    use_prefix: Boolean(data.use_prefix ?? true),
    action_type: text(data.action_type, 'reply'),
    extra_val: text(data.extra_val),
  }
  if (supabase) {
    await rows(supabase.from('server_custom_commands').upsert(command, { onConflict: 'guild_id,command_name' }))
  } else {
    await updateLocal(session, (local) => {
      local.custom_commands[guildId] = [...without(local.custom_commands[guildId]), command]
    })
  }
  return json({ status: 'saved', command })
}

async function responders(req: Request, session: Session, guildId: string) {
  const supabase = supabaseFor(session)
  if (req.method === 'GET') {
    return json(
      supabase
        ? await rows(supabase.from('server_custom_responders').select('*').eq('guild_id', guildId))
        : ((await readLocal(session)).custom_responders[guildId] ?? []),
    )
  }

  const data = await readBody(req)
  const keyword = text(data.keyword).toLowerCase().trim()
  const without = (list: CustomResponder[] = []) => list.filter((responder) => responder.keyword !== keyword)

  if (req.method === 'DELETE') {
    if (supabase) {
      await rows(supabase.from('server_custom_responders').delete().eq('guild_id', guildId).eq('keyword', keyword))
    } else {
      await updateLocal(session, (local) => {
        local.custom_responders[guildId] = without(local.custom_responders[guildId])
      })
    }
    return json({ status: 'deleted' })
  }

  if (!keyword) throw new BadRequest('Keyword is required')
  const responder: CustomResponder = {
    guild_id: guildId,
    keyword,
    match_type: text(data.match_type, 'anywhere'),
    response: text(data.response),
  }
  if (supabase) {
    await rows(supabase.from('server_custom_responders').upsert(responder, { onConflict: 'guild_id,keyword' }))
  } else {
    await updateLocal(session, (local) => {
      local.custom_responders[guildId] = [...without(local.custom_responders[guildId]), responder]
    })
  }
  return json({ status: 'saved', responder })
}

async function antinuke(req: Request, session: Session, guildId: string) {
  const supabase = supabaseFor(session)
  if (req.method === 'GET') {
    const saved = supabase
      ? (await rows(supabase.from('guild_configs').select(ANTINUKE_COLUMNS).eq('guild_id', guildId)))[0]
      : (await readLocal(session)).antinuke_configs[guildId]
    return json(
      saved ?? {
        guild_id: guildId,
        enabled: false,
        punishment: 'quarantine',
        quarantine_role_id: null,
        log_channel_id: null,
        thresholds: DEFAULT_THRESHOLDS,
      },
    )
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const data = await readBody(req)
  const config = {
    guild_id: guildId,
    enabled: Boolean(data.enabled),
    punishment: text(data.punishment, 'quarantine'),
    quarantine_role_id: optionalId(data.quarantine_role_id, 'Quarantine role'),
    log_channel_id: optionalId(data.log_channel_id, 'Log channel'),
    thresholds: data.thresholds ?? DEFAULT_THRESHOLDS,
  }
  if (supabase) {
    await rows(supabase.from('guild_configs').upsert(config))
  } else {
    await updateLocal(session, (local) => {
      local.antinuke_configs[guildId] = config
    })
  }
  return json({ status: 'saved', config })
}

const resources = new Map(Object.entries({ overview, commands, responders, antinuke }))

export default apiHandler(async (req: Request, context: Context) => {
  const { guildId, resource } = context.params
  const handler = resources.get(resource)
  if (!handler || !/^\d+$/.test(guildId)) return notFound()

  const session = await readSession(context)
  if (!session.user) return json({ error: 'Unauthorized' }, 401)
  if (!canManageGuild(session, guildId)) return json({ error: 'Forbidden' }, 403)
  if (resource === 'overview' && req.method !== 'GET') return json({ error: 'Method not allowed' }, 405)
  return handler(req, session, guildId)
})

export const config: Config = {
  path: '/api/guild/:guildId/:resource',
  method: ['GET', 'POST', 'DELETE'],
}
