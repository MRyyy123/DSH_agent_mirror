/** Small, dependency-free helpers shared by the transcript adapters. */

export function truncateText(value, max, marker = '\n…〔已截断〕') {
  const text = typeof value === 'string' ? value : value == null ? '' : String(value)
  if (!Number.isFinite(max) || max <= 0 || text.length <= max) return text
  return text.slice(0, Math.max(0, max - marker.length)) + marker
}

export function oneLine(value, max = 120) {
  const text = String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\t ]+/g, ' ')
    .replace(/\n+/g, ' ')
    .replace(/\*\*|__|`/g, '')
    .trim()
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text
}

/** Convert ISO strings, numeric seconds/milliseconds, or Date values into epoch ms. */
export function toEpochMs(value) {
  if (value == null) return null
  if (value instanceof Date) {
    const ms = value.getTime()
    return Number.isFinite(ms) ? ms : null
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 1e14) return Math.floor(value / 1000)
    if (value > 1e11) return Math.floor(value)
    if (value > 1e8) return Math.floor(value * 1000)
    return Math.floor(value)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) return toEpochMs(Number(trimmed))
    const ms = Date.parse(trimmed)
    return Number.isFinite(ms) ? ms : null
  }
  return null
}

export function isoTime(ms) {
  return typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

export function safeJsonStringify(value, space = 0) {
  try {
    return JSON.stringify(value, (_key, item) => {
      if (typeof item === 'bigint') return String(item)
      return item
    }, space) ?? ''
  } catch {
    return String(value ?? '')
  }
}

export function stripDataUrl(text) {
  return String(text ?? '').replace(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g, '[内嵌图片]')
}

/** Collapse the many text container shapes used by Codex/Claude/MCP. */
export function extractText(value, depth = 0) {
  if (value == null || depth > 8) return ''
  if (typeof value === 'string') return stripDataUrl(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    return value.map(item => extractText(item, depth + 1)).filter(Boolean).join('\n')
  }
  if (typeof value !== 'object') return ''
  const record = value
  if (typeof record.text === 'string') return stripDataUrl(record.text)
  if (typeof record.content === 'string') return stripDataUrl(record.content)
  if (Array.isArray(record.content)) return extractText(record.content, depth + 1)
  if (record.output !== undefined) return extractText(record.output, depth + 1)
  if (record.result !== undefined) return extractText(record.result, depth + 1)
  if (record.value !== undefined && typeof record.value === 'string') return stripDataUrl(record.value)
  const seen = new Set()
  try {
    return safeJsonStringify(record, 2)
  } catch {
    return seen.size ? '' : ''
  }
}

export function decodeFileUri(value) {
  if (typeof value !== 'string' || value.length === 0) return ''
  if (!value.startsWith('file:')) return value
  try {
    const url = new URL(value)
    let pathname = decodeURIComponent(url.pathname)
    if (/^\/[A-Za-z]:/.test(pathname)) pathname = pathname.slice(1)
    return pathname
  } catch {
    return value
  }
}

export function basenameAny(value) {
  if (typeof value !== 'string' || value.length === 0) return ''
  const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '')
  return normalized.slice(normalized.lastIndexOf('/') + 1)
}

/**
 * Turn argv or shell text from a Codex CommandExecution into the command a
 * human would type. PowerShell/bash wrappers are unwrapped.
 */
export function displayCommandFromValue(value) {
  if (typeof value === 'string') return value.trim()
  if (!Array.isArray(value)) return ''
  const parts = value.map(part => String(part ?? ''))
  if (parts.length === 0) return ''
  const exe = basenameAny(parts[0]).toLowerCase().replace(/\.exe$/, '')
  const wrapperIndex = parts.findIndex(part => ['-command', '-c', '-lc', '/c'].includes(String(part).toLowerCase()))
  if (wrapperIndex >= 0 && wrapperIndex + 1 < parts.length) {
    const shell = exe.includes('powershell') || exe === 'pwsh' || exe === 'cmd'
    if (shell || exe === 'bash' || exe === 'sh' || exe === 'zsh') {
      return parts.slice(wrapperIndex + 1).join(' ').trim()
    }
  }
  return parts.map(part => /\s/.test(part) ? JSON.stringify(part) : part).join(' ')
}

export function splitKinds(value) {
  if (value == null || value === '') return null
  const raw = Array.isArray(value) ? value : String(value).split(',')
  const valid = new Set(['thought', 'command', 'result', 'user', 'message'])
  const kinds = [...new Set(raw.map(item => String(item).trim().toLowerCase()).filter(item => valid.has(item)))]
  return kinds.length > 0 ? kinds : null
}

export function clampInt(value, min, max, fallback) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(number)))
}

export function relativeTime(ms, now = Date.now()) {
  if (!Number.isFinite(ms)) return '未知时间'
  const delta = Math.max(0, now - ms)
  if (delta < 10_000) return '刚刚'
  if (delta < 60_000) return `${Math.floor(delta / 1000)} 秒前`
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`
  return `${Math.floor(delta / 86_400_000)} 天前`
}
