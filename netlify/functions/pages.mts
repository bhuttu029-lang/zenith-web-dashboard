import { randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Config, Context } from '@netlify/functions'
import nunjucks from 'nunjucks'
import { DISCORD_API_BASE, discordConfig, discordRedirectUri, oauthConfigured, ownerId } from '../lib/config.mts'
import { notFound } from '../lib/http.mts'
import {
  clearSession,
  isManageable,
  isOwner,
  readSession,
  writeSession,
  type Guild,
  type User,
} from '../lib/session.mts'

// The templates are written for Jinja. Nunjucks renders them as they are with these two adjustments.
nunjucks.installJinjaCompat()
const templates = new nunjucks.Environment(new nunjucks.FileSystemLoader(join(process.cwd(), 'templates')), {
  autoescape: true,
})
// Slicing a string gives an array in Nunjucks, which its own `upper` can't handle.
templates.addFilter('upper', (value: unknown) =>
  (Array.isArray(value) ? value.join('') : String(value ?? '')).toUpperCase(),
)

const render = (template: string, data: object) =>
  new Response(templates.render(template, data), {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })

const redirect = (location: string) =>
  new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store' } })

async function index(_req: Request, context: Context) {
  const { user } = await readSession(context)
  return render('index.html', { user, oauth_configured: oauthConfigured() })
}

async function login(req: Request, context: Context) {
  const { clientId } = discordConfig()
  if (!clientId || !oauthConfigured()) return redirect('/demo-login')

  const state = randomBytes(16).toString('base64url')
  await writeSession(req, context, { oauth_state: state })
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: discordRedirectUri(req),
    response_type: 'code',
    scope: 'identify guilds',
    state,
  })
  return redirect(`https://discord.com/oauth2/authorize?${params}`)
}

async function callback(req: Request, context: Context) {
  const { clientId, clientSecret } = discordConfig()
  if (!clientId || !clientSecret) return redirect('/')

  const query = new URL(req.url).searchParams
  const { oauth_state: expectedState } = await readSession(context)
  if (!expectedState || query.get('state') !== expectedState) {
    return new Response('Invalid OAuth state', { status: 400 })
  }
  const code = query.get('code')
  if (!code) return redirect('/')

  const timeout = () => AbortSignal.timeout(10_000)
  const tokenResponse = await fetch(`${DISCORD_API_BASE}/oauth2/token`, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'authorization_code',
      code,
      redirect_uri: discordRedirectUri(req),
    }),
    signal: timeout(),
  })
  if (!tokenResponse.ok) {
    console.error('[OAUTH] Token exchange failed:', tokenResponse.status, await tokenResponse.text())
    return new Response('Discord login failed. Please try again.', { status: 400 })
  }

  const { access_token: accessToken } = (await tokenResponse.json()) as { access_token: string }
  const headers = { Authorization: `Bearer ${accessToken}` }
  const [userResponse, guildsResponse] = await Promise.all([
    fetch(`${DISCORD_API_BASE}/users/@me`, { headers, signal: timeout() }),
    fetch(`${DISCORD_API_BASE}/users/@me/guilds`, { headers, signal: timeout() }),
  ])
  if (!userResponse.ok) return new Response('Failed to fetch Discord user profile', { status: 400 })

  // Browsers drop cookies over 4 KB, so keep only the servers and fields the dashboard uses.
  const { id, username, global_name } = (await userResponse.json()) as User
  const guilds = guildsResponse.ok ? ((await guildsResponse.json()) as Guild[]) : []
  await writeSession(req, context, {
    user: { id, username, global_name },
    guilds: guilds
      .filter(isManageable)
      .map(({ id, name, owner, permissions }) => ({ id, name, owner, permissions })),
  })
  return redirect('/dashboard')
}

/** Previews the dashboard with sample data. Only available until Discord login is configured. */
async function demoLogin(req: Request, context: Context) {
  if (oauthConfigured()) return redirect('/')

  const asOwner = new URL(req.url).searchParams.get('owner') === '1'
  await writeSession(req, context, {
    user: asOwner
      ? { id: ownerId(), username: '1_solas', global_name: '1_solas (Owner)' }
      : { id: '999888777666555444', username: 'ServerAdmin', global_name: 'Server Admin' },
    guilds: [
      { id: '1404532672415400017', name: 'Zenith HQ', owner: true, permissions: '8' },
      { id: '1388654994307158156', name: 'Community Lounge', owner: false, permissions: '32' },
    ],
    demo_id: randomUUID(),
  })
  return redirect('/dashboard')
}

async function logout(_req: Request, context: Context) {
  clearSession(context)
  return redirect('/')
}

async function dashboard(_req: Request, context: Context) {
  const session = await readSession(context)
  if (!session.user) return redirect('/')
  const guilds = (session.guilds ?? []).filter(isManageable)
  return render('dashboard.html', {
    user: session.user,
    // Unlike Jinja, Nunjucks treats an empty list as true.
    guilds: guilds.length ? guilds : null,
    is_owner: isOwner(session),
    is_demo: Boolean(session.demo_id),
  })
}

/** Answers 404 to everyone but the owner, so the panel stays hidden. */
async function vault(_req: Request, context: Context) {
  const session = await readSession(context)
  if (!isOwner(session)) return notFound()
  return render('admin_vault.html', { user: session.user, owner_id: ownerId() })
}

const routes: Record<string, (req: Request, context: Context) => Promise<Response>> = {
  '/': index,
  '/login': login,
  '/callback': callback,
  '/demo-login': demoLogin,
  '/logout': logout,
  '/dashboard': dashboard,
  '/vault-1304013684577665074': vault,
}

export default async (req: Request, context: Context) => {
  const path = new URL(req.url).pathname.replace(/(.)\/$/, '$1')
  return (await routes[path]?.(req, context)) ?? notFound()
}

export const config: Config = {
  path: ['/', '/login', '/callback', '/demo-login', '/logout', '/dashboard', '/vault-1304013684577665074'],
  method: 'GET',
}
