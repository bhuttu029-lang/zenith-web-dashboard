import { createHmac, timingSafeEqual } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import type { Context } from '@netlify/functions'
import { ownerId, sessionSecret } from './config.mts'
import { generatedSessionSecret } from './store.mts'

export interface User {
  id: string
  username: string
  global_name: string | null
}

export interface Guild {
  id: string
  name: string
  owner: boolean
  permissions: string
}

export interface Session {
  user?: User
  guilds?: Guild[]
  /** Set only for demo logins, which never reach Supabase. */
  demo_id?: string
  oauth_state?: string
}

const COOKIE = 'session'
const MAX_AGE_SECONDS = 7 * 24 * 60 * 60

let cachedSecret: string | undefined

async function sign(payload: string): Promise<string> {
  cachedSecret ??= sessionSecret() ?? (await generatedSessionSecret())
  return createHmac('sha256', cachedSecret).update(payload).digest('base64url')
}

export async function readSession(context: Context): Promise<Session> {
  const [payload, signature] = (context.cookies.get(COOKIE) ?? '').split('.')
  if (!payload || !signature) return {}

  const expected = Buffer.from(await sign(payload))
  const actual = Buffer.from(signature)
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return {}

  const { expires, session } = JSON.parse(inflateRawSync(Buffer.from(payload, 'base64url')).toString())
  return expires > Date.now() ? session : {}
}

export async function writeSession(req: Request, context: Context, session: Session): Promise<void> {
  const body = JSON.stringify({ expires: Date.now() + MAX_AGE_SECONDS * 1000, session })
  const payload = deflateRawSync(body).toString('base64url')
  context.cookies.set({
    name: COOKIE,
    value: `${payload}.${await sign(payload)}`,
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: new URL(req.url).protocol === 'https:',
  })
}

export const clearSession = (context: Context) => context.cookies.delete({ name: COOKIE, path: '/' })

export const isOwner = (session: Session) => session.user?.id === ownerId()

/** Owner, Administrator (0x8) or Manage Guild (0x20). */
export const isManageable = (guild: Pick<Guild, 'owner' | 'permissions'>) =>
  guild.owner || (BigInt(guild.permissions || 0) & 0x28n) !== 0n

export const canManageGuild = (session: Session, guildId: string) =>
  isOwner(session) || (session.guilds ?? []).some((guild) => guild.id === guildId && isManageable(guild))
