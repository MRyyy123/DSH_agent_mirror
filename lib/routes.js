import { clampInt } from './core/util.js'

export const ROUTE_PREFIX = '/plugins/dsh-agent-mirror/api'
export const OVERVIEW_PATH = `${ROUTE_PREFIX}/overview`
export const SESSION_PATH = `${ROUTE_PREFIX}/session`
const LOOPBACK_REMOTES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

function hostnameFromHostHeader(host) {
  const lower = String(host || '').trim().toLowerCase()
  if (!lower) return ''
  if (lower.startsWith('[')) {
    const end = lower.indexOf(']')
    return end > 0 ? lower.slice(1, end) : ''
  }
  return lower.split(':')[0]
}

/** Read-only routes are exposed only to loopback, same-origin / DSH desktop pages. */
export function isTrustedReadRequest(req) {
  const remote = req.socket?.remoteAddress || ''
  if (!LOOPBACK_REMOTES.has(remote)) return false
  const host = req.headers.host
  const hostname = hostnameFromHostHeader(host)
  if (!['127.0.0.1', 'localhost', '::1'].includes(hostname)) return false
  const origin = req.headers.origin
  if (origin !== undefined) {
    const lower = String(origin).trim().toLowerCase()
    if (lower === 'dsh-app://app') return true
    try {
      const parsed = new URL(lower)
      return parsed.host.toLowerCase() === String(host).trim().toLowerCase()
    } catch {
      return false
    }
  }
  if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') return false
  return true
}

function sendJson(res, status, value) {
  if (res.destroyed) return
  if (res.headersSent) {
    res.end()
    return
  }
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function fail(res, status, error) {
  sendJson(res, status, { error })
}

/**
 * Create the plugin's exact-path GET routes. Every handler waits for the
 * store's own poller rather than launching a second filesystem walk.
 */
export function createRoutes(store) {
  const overview = {
    kind: 'exact',
    path: OVERVIEW_PATH,
    async handler(req, res) {
      if (!isTrustedReadRequest(req)) return fail(res, 403, 'forbidden')
      if (req.method !== 'GET') {
        res.setHeader?.('allow', 'GET')
        return fail(res, 405, 'method not allowed')
      }
      try {
        await store.ensureFresh(1200)
        return sendJson(res, 200, store.overview())
      } catch (error) {
        return fail(res, 500, error instanceof Error ? error.message : 'overview failed')
      }
    },
  }

  const session = {
    kind: 'exact',
    path: SESSION_PATH,
    async handler(req, res) {
      if (!isTrustedReadRequest(req)) return fail(res, 403, 'forbidden')
      if (req.method !== 'GET') {
        res.setHeader?.('allow', 'GET')
        return fail(res, 405, 'method not allowed')
      }
      try {
        const url = new URL(req.url || '/', 'http://localhost')
        const ids = url.searchParams.getAll('id')
        if (ids.length !== 1 || ids[0].trim().length === 0 || ids[0].length > 240) {
          return fail(res, 400, 'a single id parameter is required')
        }
        const agent = url.searchParams.get('agent') || undefined
        if (agent !== undefined && agent !== 'chatgpt' && agent !== 'claude') {
          return fail(res, 400, 'agent must be chatgpt or claude')
        }
        const view = await store.sessionView(ids[0], {
          agent,
          limit: clampInt(url.searchParams.get('limit'), 1, 600, 240),
          sinceMinutes: url.searchParams.has('sinceMinutes') ? Number(url.searchParams.get('sinceMinutes')) : undefined,
          kinds: url.searchParams.get('kinds') || undefined,
          search: url.searchParams.get('search') || undefined,
          maxChars: clampInt(url.searchParams.get('maxChars'), 400, 16_000, 6000),
        })
        if (!view) return fail(res, 404, 'session not found')
        return sendJson(res, 200, view)
      } catch (error) {
        return fail(res, 500, error instanceof Error ? error.message : 'session read failed')
      }
    },
  }

  return [overview, session]
}

export { sendJson }
