import type { Context } from '@netlify/functions'

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

export const notFound = () => new Response('Not Found', { status: 404 })

export class BadRequest extends Error {}

export async function readBody(req: Request): Promise<Record<string, unknown>> {
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequest('A JSON object is required')
  return body
}

export const text = (value: unknown, fallback = '') =>
  value === undefined || value === null ? fallback : String(value)

/** Answers with JSON when a handler fails, so the pages' fetch calls always get JSON back. */
export const apiHandler =
  (handler: (req: Request, context: Context) => Promise<Response>) => async (req: Request, context: Context) => {
    try {
      return await handler(req, context)
    } catch (error) {
      if (error instanceof BadRequest) return json({ error: error.message }, 400)
      console.error('[API]', error)
      return json({ error: 'Internal server error' }, 500)
    }
  }
