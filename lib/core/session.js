import { isoTime, safeJsonStringify, toEpochMs, truncateText } from './util.js'

export const AGENT_LABELS = { chatgpt: 'ChatGPT', claude: 'Claude' }

/**
 * A mutable, in-memory projection of one transcript. It contains no raw
 * credentials or provider payloads beyond what the normalized events expose.
 */
export function createSession(filePath, agent) {
  return {
    filePath,
    agent,
    id: '',
    title: '',
    customTitle: '',
    agentName: '',
    derivedTitle: '',
    cwd: '',
    model: '',
    effort: '',
    gitBranch: '',
    entrypoint: '',
    cliVersion: '',
    startedAt: null,
    lastEventAt: null,
    mtimeMs: 0,
    size: 0,
    offset: 0,
    remainder: '',
    decoder: null,
    events: [],
    eventIndex: new Map(),
    callIndex: new Map(),
    pendingResults: new Map(),
    files: new Map(),
    turnActive: false,
    aborted: false,
    lastTurnStartedAt: null,
    lastTurnCompletedAt: null,
    lastPrompt: '',
    hasItemEvents: false,
    fallbackActive: false,
    parseErrors: 0,
    archived: false,
    _fallbackIds: [],
  }
}

export function resetSession(session) {
  const fresh = createSession(session.filePath, session.agent)
  // Preserve the object identity held by callers.
  for (const key of Object.keys(session)) delete session[key]
  Object.assign(session, fresh)
  return session
}

export function ensureSessionId(session, fallback) {
  if (!session.id) session.id = fallback || ''
  return session.id
}

function normalizeEventText(session, event, maxTextChars) {
  for (const key of ['title', 'text', 'detail', 'command', 'output', 'args']) {
    if (event[key] == null) continue
    event[key] = truncateText(String(event[key]), maxTextChars)
  }
  for (const key of ['error', 'redacted', 'truncated']) {
    if (event[key] === undefined) event[key] = false
  }
  if (!Number.isFinite(event.ts)) event.ts = session.lastEventAt ?? session.mtimeMs ?? Date.now()
  event.agent = session.agent
  event.sessionId = session.id
  return event
}

export function addEvent(session, input, options = {}) {
  if (!input || typeof input !== 'object') return null
  const maxTextChars = options.maxTextChars ?? 40_000
  const now = Date.now()
  const ts = toEpochMs(input.ts) ?? session.lastEventAt ?? session.mtimeMs ?? now
  let event = input.id ? session.eventIndex.get(input.id) : undefined
  if (event) {
    for (const [key, value] of Object.entries(input)) {
      if (value !== undefined) event[key] = value
    }
    event.ts = ts
    normalizeEventText(session, event, maxTextChars)
  } else {
    event = { ...input, ts, kind: input.kind || 'message', text: input.text ?? '', title: input.title ?? '' }
    normalizeEventText(session, event, maxTextChars)
    session.events.push(event)
    if (event.id) session.eventIndex.set(event.id, event)
  }
  if (event.callId) session.callIndex.set(event.callId, event)
  if (session.lastEventAt == null || ts > session.lastEventAt) session.lastEventAt = ts
  return event
}

export function attachToolResult(session, callId, result, options = {}) {
  if (!callId) return null
  const output = typeof result.output === 'string' ? result.output : ''
  const isError = result.isError === true || result.is_error === true
  const event = session.callIndex.get(callId)
  if (!event) {
    session.pendingResults.set(callId, { ...result, output })
    return null
  }
  event.output = truncateText(output, options.maxTextChars ?? 40_000)
  event.error = Boolean(isError || event.error)
  event.status = event.error ? 'error' : 'done'
  if (result.ts != null) event.completedAt = toEpochMs(result.ts)
  if (result.exitCode != null) event.exitCode = result.exitCode
  return event
}

export function addFile(session, filePath, action, eventId) {
  if (typeof filePath !== 'string' || filePath.trim().length === 0) return
  const clean = filePath.replace(/^file:\/\/\//, '').trim()
  const existing = session.files.get(clean)
  if (existing) {
    existing.actions = [...new Set([...existing.actions, action || 'modified'])]
  } else {
    session.files.set(clean, { path: clean, actions: [action || 'modified'], eventId: eventId || null })
  }
}

export function clearFallbackEvents(session) {
  if (session._fallbackIds.length === 0) return
  const ids = new Set(session._fallbackIds)
  session.events = session.events.filter(event => !ids.has(event.id))
  for (const id of ids) session.eventIndex.delete(id)
  session.callIndex.clear()
  for (const event of session.events) if (event.callId) session.callIndex.set(event.callId, event)
  session._fallbackIds = []
  session.fallbackActive = false
}

export function countKinds(session) {
  const counts = { thought: 0, command: 0, result: 0, user: 0, message: 0, redactedThoughts: 0, errors: 0, runningTools: 0 }
  for (const event of session.events) {
    if (counts[event.kind] !== undefined) counts[event.kind] += 1
    if (event.kind === 'thought' && event.redacted) counts.redactedThoughts += 1
    if (event.error) counts.errors += 1
    if (event.kind === 'command' && event.status === 'running') counts.runningTools += 1
  }
  return counts
}

export function sessionTitle(session) {
  return session.customTitle || session.title || session.agentName || session.derivedTitle || `${AGENT_LABELS[session.agent] || session.agent} 会话`
}

export function serializeEvent(event, options = {}) {
  const maxChars = options.maxChars ?? 4000
  const includeOutput = options.includeOutput !== false
  const out = {
    id: event.id,
    ts: event.ts,
    kind: event.kind,
    title: truncateText(event.title || '', Math.min(maxChars, 600)),
    text: truncateText(event.text || '', maxChars),
    redacted: Boolean(event.redacted),
    error: Boolean(event.error),
  }
  if (event.text && event.text.length > maxChars) out.truncated = true
  for (const key of ['tool', 'status', 'phase', 'reasoningKind', 'exitCode', 'durationMs', 'cwd', 'sidechain']) {
    if (event[key] !== undefined && event[key] !== null && event[key] !== '') out[key] = event[key]
  }
  if (event.command) out.command = truncateText(event.command, maxChars)
  if (event.detail) {
    out.detail = truncateText(event.detail, options.maxDetailChars ?? Math.min(maxChars, 8000))
  }
  if (event.files?.length) out.files = event.files.slice(0, 80)
  if (includeOutput && event.output) out.output = truncateText(event.output, options.maxOutputChars ?? Math.min(maxChars, 8000))
  if (event.args) out.args = truncateText(event.args, Math.min(maxChars, 1500))
  return out
}

export function snapshotSession(session, status = 'ended') {
  const counts = countKinds(session)
  return {
    id: session.id,
    agent: session.agent,
    title: sessionTitle(session),
    cwd: session.cwd || '',
    model: session.model || '',
    effort: session.effort || '',
    gitBranch: session.gitBranch || '',
    entrypoint: session.entrypoint || '',
    status,
    turnActive: Boolean(session.turnActive),
    archived: Boolean(session.archived),
    startedAt: session.startedAt,
    lastEventAt: session.lastEventAt,
    updatedAt: session.mtimeMs || session.lastEventAt || null,
    counts,
    deliverables: [...session.files.values()].map(file => ({
      path: file.path,
      name: file.path.replace(/\\/g, '/').split('/').pop() || file.path,
      actions: file.actions,
    })).slice(0, 60),
    source: session.filePath ? session.filePath.replace(/\\/g, '/').split('/').slice(-3).join('/') : '',
  }
}

/** Deterministic debug representation used by the CLI probe. */
export function debugSession(session) {
  return safeJsonStringify(snapshotSession(session), 2)
}

export function makeId(...parts) {
  return parts.filter(part => part !== undefined && part !== null && part !== '').join(':')
}

export { isoTime }
