export const DISCORD_API_BASE = 'https://discord.com/api/v10'

const env = (name: string) => Netlify.env.get(name)?.trim() || undefined

export const discordConfig = () => ({
  clientId: env('DISCORD_CLIENT_ID'),
  clientSecret: env('DISCORD_CLIENT_SECRET'),
})

export const oauthConfigured = () => {
  const { clientId, clientSecret } = discordConfig()
  return Boolean(clientId && clientSecret)
}

/** Defaults to /callback on whichever address the visitor is using. */
export const discordRedirectUri = (req: Request) =>
  env('DISCORD_REDIRECT_URI') ?? `${new URL(req.url).origin}/callback`

export const ownerId = () => env('OWNER_ID') ?? '1304013684577665074'

export const supabaseConfig = () => ({ url: env('SUPABASE_URL'), key: env('SUPABASE_KEY') })

export const sessionSecret = () => env('FLASK_SECRET_KEY')
