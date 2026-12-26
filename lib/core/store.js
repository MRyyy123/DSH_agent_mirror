import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { reduceClaudeRecord } from './claude.js'
import { codexIdFromPath, reduceCodexRecord } from './codex.js'
import {
  createSession,
  resetSession,
  serializeEvent,
  snapshotSession,
} from './session.js'
import { clampInt, splitKinds } from './util.js'

const ACTIVE_RANK = { working: 0, waiting: 1, idle: 2, ended: 3, archived: 4 }

async function walkJsonl(root, out = []) {
  let entries
  try {
    entries = await fs.readdir(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(root, entry.name)
    if (entry.isDirectory()) {
      await walkJsonl(full, out)
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.jsonl')) {
      out.push(full)
    }
  }
  return out
}

async function statSafe(filePath, options) {
  try {
    return await fs.stat(filePath, options)
  } catch {
    return null
  }
}

async function readRange(filePath, start, end) {
  if (end <= start) return Buffer.alloc(0)
  const handle = await fs.open(filePath, 'r')
  try {
    const buffer = Buffer.allocUnsafe(end - start)
    let total = 0
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, start + total)
      if (!bytesRead) break
      total += bytesRead
    }
    return buffer.subarray(0, total)
  } finally {
    await handle.close()
  }
}

function execFileText(file, args, timeout = 5000) {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      windowsHide: true,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8',
    }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })
}

/**
 * Local-only transcript indexer. It never writes to the observed transcripts
 * and never calls a model or network service.
 */
export class AgentMirrorStore {
  constructor(options = {}) {
    this.homeDir = options.homeDir || os.homedir()
    this.codexHome = options.codexHome || process.env.CODEX_HOME || path.join(this.homeDir, '.codex')
    this.claudeHome = options.claudeHome || path.join(this.homeDir, '.claude')
    this.pollMs = clampInt(options.pollMs, 250, 60_000, 1500)
    this.processPollMs = clampInt(options.processPollMs, 1000, 120_000, 5000)
    this.maxSessionsPerAgent = clampInt(options.maxSessionsPerAgent, 1, 100, 20)
    this.lookbackHours = Number.isFinite(Number(options.lookbackHours)) ? Math.max(0.01, Number(options.lookbackHours)) : 168
    this.includeArchived = options.includeArchived !== false
    this.processDetection = options.processDetection !== false
    this.initialBytes = clampInt(options.initialBytes, 64 * 1024, 64 * 1024 * 1024, 8 * 1024 * 1024)
    this.maxTextChars = clampInt(options.maxTextChars, 2000, 200_000, 40_000)
    this.staleActiveMs = clampInt(options.staleActiveMs, 30_000, 3_600_000, 15 * 60_000)

    this.sessionsByPath = new Map()
    this.descriptors = new Map()
    this.codexTitles = new Map()
    this.claudeLive = new Map()
    this.sourceDirs = { chatgpt: false, claude: false }
    this.processes = { dsh: true, chatgpt: false, claude: false, pids: new Set(), names: new Set() }
    this.lastScanAt = 0
    this.lastProcessAt = 0
    this.lastError = null
    this.lastProcessError = null
    this.scanning = null
    this.timer = null
    this.processTimer = null
    this.stopped = true
    this.stats = { filesDiscovered: 0, filesLoaded: 0, parseErrors: 0, lastDurationMs: 0 }
  }

  start() {
    if (!this.stopped) return
    this.stopped = false
    void this.refresh()
    if (this.processDetection) {
      void this.refreshProcesses()
      this.processTimer = setInterval(() => { void this.refreshProcesses() }, this.processPollMs)
      this.processTimer.unref?.()
    }
    this.timer = setInterval(() => { void this.refresh() }, this.pollMs)
    this.timer.unref?.()
  }

  stop() {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    if (this.processTimer) clearInterval(this.processTimer)
    this.timer = null
    this.processTimer = null
  }

  async refreshProcesses() {
    if (!this.processDetection) return
    try {
      const { names, pids } = await listProcesses()
      this.processes = {
        dsh: names.has('deepseek harness.exe') || names.has('dsh.exe') || names.has('dsh') || names.has('deepseek-harness'),
        chatgpt: names.has('chatgpt.exe') || names.has('codex.exe') || names.has('codex'),
        claude: names.has('claude.exe') || names.has('claude') || names.has('claude-code'),
        pids,
        names,
      }
      this.lastProcessAt = Date.now()
      this.lastProcessError = null
    } catch (error) {
      this.lastProcessError = error instanceof Error ? error.message : String(error)
    }
  }

  refresh() {
    if (this.scanning) return this.scanning
    this.scanning = this.scan()
      .catch(error => {
        this.lastError = error instanceof Error ? error.message : String(error)
      })
      .finally(() => {
        this.scanning = null
      })
    return this.scanning
  }

  async ensureFresh(maxAgeMs = 700) {
    if (this.scanning) return this.scanning
    if (Date.now() - this.lastScanAt > maxAgeMs) return this.refresh()
    return undefined
  }

  async scan() {
    const started = Date.now()
    if (this.processDetection && started - this.lastProcessAt > this.processPollMs) {
      await this.refreshProcesses()
    }
    await Promise.all([this.discover(), this.readCodexTitles(), this.readClaudeLive()])
    const now = Date.now()
    const cutoff = now - this.lookbackHours * 3_600_000
    const chosen = new Set()

    for (const agent of ['chatgpt', 'claude']) {
      const all = [...this.descriptors.values()]
        .filter(item => item.agent === agent)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
      const withinLookback = all.filter(item => item.mtimeMs >= cutoff)
      const pool = withinLookback.length > 0 ? withinLookback : all
      for (const item of pool.slice(0, this.maxSessionsPerAgent)) chosen.add(item.filePath)
    }

    let parseErrors = 0
    for (const [filePath, session] of this.sessionsByPath) {
      if (!chosen.has(filePath)) {
        this.sessionsByPath.delete(filePath)
        parseErrors += session.parseErrors
      }
    }
    for (const filePath of chosen) {
      const descriptor = this.descriptors.get(filePath)
      if (!descriptor) continue
      try {
        const session = await this.syncFile(descriptor)
        if (session) parseErrors += session.parseErrors
      } catch {
        // A transcript being rotated while read is retried on the next poll.
      }
    }
    for (const session of this.sessionsByPath.values()) {
      this.applyExternalMetadata(session)
    }
    this.stats = {
      filesDiscovered: this.descriptors.size,
      filesLoaded: this.sessionsByPath.size,
      parseErrors,
      lastDurationMs: Date.now() - started,
    }
    this.lastScanAt = Date.now()
    this.lastError = null
  }

  async discover() {
    const roots = [
      { agent: 'chatgpt', root: path.join(this.codexHome, 'sessions'), archived: false },
      ...(this.includeArchived ? [{ agent: 'chatgpt', root: path.join(this.codexHome, 'archived_sessions'), archived: true }] : []),
      { agent: 'claude', root: path.join(this.claudeHome, 'projects'), archived: false },
    ]
    const next = new Map()
    const dirs = { chatgpt: false, claude: false }
    for (const { agent, root, archived } of roots) {
      const stat = await statSafe(root)
      if (!stat?.isDirectory()) continue
      dirs[agent] = true
      const files = await walkJsonl(root)
      for (const filePath of files) {
        const info = await statSafe(filePath)
        if (!info?.isFile()) continue
        const baseId = basenameId(filePath)
        next.set(filePath, {
          filePath,
          agent,
          archived,
          mtimeMs: info.mtimeMs,
          size: info.size,
          baseId,
        })
      }
    }
    this.descriptors = next
    this.sourceDirs = dirs
  }

  async readCodexTitles() {
    const filePath = path.join(this.codexHome, 'session_index.jsonl')
    const stat = await statSafe(filePath)
    if (!stat?.isFile()) return
    let text
    try {
      text = await fs.readFile(filePath, 'utf8')
    } catch {
      return
    }
    const titles = new Map()
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const record = JSON.parse(line)
        if (typeof record.id === 'string' && typeof record.thread_name === 'string' && record.thread_name.trim()) {
          titles.set(record.id, record.thread_name.trim())
        }
      } catch {
        // The append-only index may end in a partial line.
      }
    }
    if (titles.size > 0) this.codexTitles = titles
  }

  async readClaudeLive() {
    const root = path.join(this.claudeHome, 'sessions')
    let entries
    try {
      entries = await fs.readdir(root, { withFileTypes: true })
    } catch {
      return
    }
    const live = new Map()
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      try {
        const record = JSON.parse(await fs.readFile(path.join(root, entry.name), 'utf8'))
        if (typeof record.sessionId === 'string') live.set(record.sessionId, record)
      } catch {
        // A session metadata file can be replaced while Claude updates it.
      }
    }
    if (live.size > 0 || entries.length === 0) this.claudeLive = live
  }

  applyExternalMetadata(session) {
    if (session.agent === 'chatgpt') {
      const indexed = this.codexTitles.get(session.id)
      if (indexed) session.customTitle = indexed
    }
  }

  async syncFile(descriptor) {
    let session = this.sessionsByPath.get(descriptor.filePath)
    const stat = await statSafe(descriptor.filePath)
    if (!stat?.isFile()) {
      this.sessionsByPath.delete(descriptor.filePath)
      return null
    }
    const shrunk = Boolean(session) && stat.size < session.offset
    const rewrittenSameSize = Boolean(session) && session.offset > 0 && stat.size === session.offset && stat.mtimeMs !== session.mtimeMs
    if (!session || shrunk || rewrittenSameSize) {
      session = session ? resetSession(session) : createSession(descriptor.filePath, descriptor.agent)
      session.id = descriptor.baseId
      session.archived = descriptor.archived
      session.startedAt = Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs > 0 ? stat.birthtimeMs : null
      this.sessionsByPath.set(descriptor.filePath, session)
    }
    session.archived = descriptor.archived
    if (stat.size === session.offset && stat.mtimeMs === session.mtimeMs) {
      session.mtimeMs = stat.mtimeMs
      return session
    }

    let start = session.offset
    let skipPartial = false
    if (start === 0 && stat.size > this.initialBytes) {
      start = stat.size - this.initialBytes
      skipPartial = true
    }
    const buffer = await readRange(descriptor.filePath, start, stat.size)
    if (buffer.length === 0 && stat.size > session.offset) return session
    let text = ''
    if (skipPartial) {
      const newline = buffer.indexOf(0x0a)
      if (newline < 0) {
        session.offset = stat.size
        session.mtimeMs = stat.mtimeMs
        return session
      }
      session.remainder = ''
      session.decoder = new StringDecoder('utf8')
      session.offset = start + newline + 1
      text = buffer.subarray(newline + 1).toString('utf8')
      session.tailTruncated = true
    } else {
      if (!session.decoder) session.decoder = new StringDecoder('utf8')
      text = session.decoder.write(buffer)
      session.offset = start + buffer.length
    }
    session.size = stat.size
    session.mtimeMs = stat.mtimeMs
    const combined = session.remainder + text
    const lines = combined.split('\n')
    session.remainder = lines.pop() ?? ''
    for (const rawLine of lines) {
      const line = rawLine.replace(/\r$/, '').trim()
      if (!line) continue
      let record
      try {
        record = JSON.parse(line)
      } catch {
        session.parseErrors += 1
        continue
      }
      if (session.agent === 'chatgpt') reduceCodexRecord(session, record, { maxTextChars: this.maxTextChars })
      else reduceClaudeRecord(session, record, { maxTextChars: this.maxTextChars })
    }
    if (!session.id) session.id = descriptor.baseId
    if (session.startedAt == null) session.startedAt = session.lastEventAt ?? stat.birthtimeMs ?? null
    this.applyExternalMetadata(session)
    return session
  }

  statusForSession(session, now = Date.now()) {
    const processRunning = Boolean(this.processes[session.agent])
    const last = session.lastEventAt ?? session.mtimeMs ?? 0
    const activeData = now - last <= this.staleActiveMs
    if (session.agent === 'claude') {
      const live = this.claudeLive.get(session.id)
      if (live) {
        const pid = Number(live.pid)
        const pidAlive = !this.processDetection || !Number.isFinite(pid) || this.processes.pids.has(pid)
        if (pidAlive) {
          const liveStatus = String(live.status || '').toLowerCase()
          if (['busy', 'working', 'running', 'compacting'].includes(liveStatus)) return 'working'
          if (['waiting', 'needs_input', 'awaiting_input', 'requires_action'].includes(liveStatus)) return 'waiting'
          if (liveStatus === 'idle') return 'idle'
        }
      }
      if (processRunning) {
        if (session.turnActive || (!live && now - last < 30_000)) return 'working'
        return 'idle'
      }
      return session.archived ? 'archived' : 'ended'
    }
    if (session.turnActive && activeData && (processRunning || !this.processDetection)) return 'working'
    if (processRunning) return 'idle'
    return session.archived ? 'archived' : 'ended'
  }

  appStatus(agent, sessions) {
    const mine = sessions.filter(session => session.agent === agent)
    const working = mine.filter(session => this.statusForSession(session) === 'working').length
    const running = Boolean(this.processes[agent])
    const available = Boolean(this.sourceDirs[agent]) || mine.length > 0
    const status = working > 0 ? 'working' : running ? 'idle' : available ? 'offline' : 'absent'
    return {
      id: agent,
      name: agent === 'chatgpt' ? 'ChatGPT' : 'Claude',
      subtitle: agent === 'chatgpt' ? 'Codex 本地会话' : 'Claude Desktop / Code · 本地会话',
      available,
      running,
      working,
      status,
      sessions: mine.length,
    }
  }

  overview() {
    const now = Date.now()
    const sessions = []
    const seen = new Set()
    for (const session of this.sessionsByPath.values()) {
      if (!session.id) continue
      const key = `${session.agent}:${session.id}`
      if (seen.has(key)) continue
      seen.add(key)
      sessions.push(snapshotSession(session, this.statusForSession(session, now)))
    }
    sessions.sort((a, b) => {
      const rank = (ACTIVE_RANK[a.status] ?? 9) - (ACTIVE_RANK[b.status] ?? 9)
      if (rank !== 0) return rank
      return (b.lastEventAt ?? b.updatedAt ?? 0) - (a.lastEventAt ?? a.updatedAt ?? 0)
    })
    const apps = [
      { id: 'dsh', name: 'DeepSeek Harness', subtitle: '当前宿主 · 只读插件', available: true, running: true, working: 0, status: 'working', sessions: 0 },
      this.appStatus('chatgpt', [...this.sessionsByPath.values()]),
      this.appStatus('claude', [...this.sessionsByPath.values()]),
    ]
    return {
      generatedAt: now,
      pollMs: this.pollMs,
      apps,
      sessions,
      limits: {
        maxSessionsPerAgent: this.maxSessionsPerAgent,
        lookbackHours: this.lookbackHours,
        eventTextChars: 6000,
      },
      stats: { ...this.stats, lastScanAt: this.lastScanAt, lastProcessAt: this.lastProcessAt },
      error: this.lastError || this.lastProcessError || null,
      sources: { chatgpt: this.codexHome, claude: this.claudeHome },
    }
  }

  async findSession(id, agent) {
    const wanted = typeof id === 'string' ? id.trim() : ''
    let pool = [...this.sessionsByPath.values()]
    if (agent === 'chatgpt' || agent === 'claude') pool = pool.filter(session => session.agent === agent)
    const byRecent = (a, b) => {
      const aStatus = this.statusForSession(a)
      const bStatus = this.statusForSession(b)
      const rank = (ACTIVE_RANK[aStatus] ?? 9) - (ACTIVE_RANK[bStatus] ?? 9)
      if (rank !== 0) return rank
      return (b.lastEventAt ?? b.mtimeMs ?? 0) - (a.lastEventAt ?? a.mtimeMs ?? 0)
    }
    pool.sort(byRecent)
    if (!wanted || ['latest', 'active', 'current', '最新'].includes(wanted.toLowerCase())) return pool[0] || null
    const exact = pool.find(session => session.id === wanted)
    if (exact) return exact
    const prefix = pool.find(session => session.id.startsWith(wanted) || wanted.startsWith(session.id))
    if (prefix) return prefix

    // Read an older transcript on demand when it is not part of the recent window.
    const descriptor = [...this.descriptors.values()].find(item => {
      if (agent && item.agent !== agent) return false
      return item.baseId === wanted || item.baseId.startsWith(wanted) || path.basename(item.filePath).includes(wanted)
    })
    if (!descriptor) return null
    const session = await this.syncFile(descriptor)
    return session || null
  }

  filterEvents(session, params = {}) {
    const kinds = splitKinds(params.kinds)
    const sinceMinutes = Number(params.sinceMinutes)
    const cutoff = Number.isFinite(sinceMinutes) && sinceMinutes > 0 ? Date.now() - sinceMinutes * 60_000 : null
    const query = typeof params.search === 'string' ? params.search.trim().toLowerCase() : ''
    return session.events.filter(event => {
      if (kinds && !kinds.includes(event.kind)) return false
      if (cutoff != null && (event.ts ?? 0) < cutoff) return false
      if (query) {
        const haystack = [event.title, event.text, event.command, event.detail, event.output, event.tool].filter(Boolean).join('\n').toLowerCase()
        if (!haystack.includes(query)) return false
      }
      return true
    })
  }

  async read(params = {}) {
    await this.ensureFresh()
    const session = await this.findSession(params.session, params.agent)
    if (!session) {
      return { session: null, events: [], total: 0, matched: 0, truncatedBefore: 0, generatedAt: Date.now() }
    }
    const matched = this.filterEvents(session, params)
    const limit = clampInt(params.limit, 1, 200, 24)
    const maxChars = clampInt(params.maxChars, 200, 12_000, 1800)
    const selected = matched.slice(-limit)
    const events = selected.map(event => serializeEvent(event, {
      maxChars,
      maxOutputChars: maxChars,
      maxDetailChars: maxChars,
      includeOutput: params.includeOutput !== false,
    }))
    return {
      session: snapshotSession(session, this.statusForSession(session)),
      events,
      total: session.events.length,
      matched: matched.length,
      truncatedBefore: matched.length - selected.length,
      generatedAt: Date.now(),
    }
  }

  async sessionView(id, params = {}) {
    await this.ensureFresh()
    const session = await this.findSession(id, params.agent)
    if (!session) return null
    const matched = this.filterEvents(session, params)
    const limit = clampInt(params.limit, 1, 600, 240)
    const maxChars = clampInt(params.maxChars, 400, 16_000, 6000)
    const selected = matched.slice(-limit)
    return {
      session: snapshotSession(session, this.statusForSession(session)),
      events: selected.map(event => serializeEvent(event, {
        maxChars,
        maxOutputChars: maxChars,
        maxDetailChars: maxChars,
        includeOutput: true,
      })),
      total: session.events.length,
      matched: matched.length,
      truncatedBefore: matched.length - selected.length,
      generatedAt: Date.now(),
    }
  }
}

function basenameId(filePath) {
  if (filePath.endsWith('.jsonl') && !/[\\/]sessions[\\/]/.test(filePath) && !/[\\/]archived_sessions[\\/]/.test(filePath)) {
    return path.basename(filePath, '.jsonl')
  }
  return codexIdFromPath(filePath)
}

async function listProcesses() {
  const names = new Set()
  const pids = new Set()
  if (process.platform === 'win32') {
    const stdout = await execFileText('tasklist', ['/FO', 'CSV', '/NH'])
    for (const line of stdout.split(/\r?\n/)) {
      const match = line.match(/^"([^"]+)","(\d+)"/)
      if (!match) continue
      names.add(match[1].toLowerCase())
      const pid = Number(match[2])
      if (Number.isFinite(pid)) pids.add(pid)
    }
    return { names, pids }
  }
  const stdout = await execFileText('ps', ['-eo', 'comm=,pid='])
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.trim().match(/^(.*?)\s+(\d+)$/)
    if (!match) continue
    names.add(path.basename(match[1]).toLowerCase())
    pids.add(Number(match[2]))
  }
  return { names, pids }
}

export { basenameId, listProcesses, resetSession }
